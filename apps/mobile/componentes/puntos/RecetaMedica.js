// El doble punto por receta médica, NATIVO — `puntos/RecetaMedica` del portal
// (2026-12-08). La caja quita el desprendible de la receta, le anota el número
// del ticket, busca aquí la venta de HOY, elige el médico y le toma la foto:
// el cliente recibe los mismos puntos de su compra otra vez. Abajo, las de hoy
// o del mes, con quién las asignó. Las reglas (una vez por venta, sólo hoy, la
// venta con puntos) las decide la base (`puntos_receta_asignar`).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useAuth } from '@nucleo/context/AuthContext';
import {
  asignarRecetaMedica, buscarVentaParaReceta, fetchRecetarios, fetchRecetasMedicas, subirFotoDeDesprendible,
} from '@nucleo/data/puntos';
import { puntosTexto } from '@nucleo/utils/puntosTexto';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { hora12, fechaHora12 } from '@nucleo/utils/hora';
import { hoySV, mesSV } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { colorSistema } from '../Formulario';
import { Aviso, BotonGrande, Campo, Dato, Opciones, Seccion } from '../formulario/Piezas';
import Fotos from '../formulario/Fotos';
import { fallo, listo, trabajando } from '../Progreso';
import { MARCA } from '../inicio/marca';

const pts = puntosTexto;
// El ticket dice «97637», no «0000097637_COF».
const numeroDeTicket = (c) => String(c ?? '').split('_')[0].replace(/^0+/, '') || String(c ?? '');

export default function RecetaMedica() {
  const { user } = useAuth();
  const miSala = user?.branchId ?? user?.branch_id ?? null;
  const [medicos, setMedicos] = useState(null);
  const [numero, setNumero] = useState('');
  const [ventas, setVentas] = useState(null);
  const [elegida, setElegida] = useState(null);
  const [medico, setMedico] = useState(null);
  const [fotos, setFotos] = useState([]);
  const [ocupado, setOcupado] = useState(false);
  const [periodo, setPeriodo] = useState('hoy');
  const [lista, setLista] = useState([]);

  useEffect(() => {
    fetchRecetarios()
      .then((m) => { setMedicos(m); if (m.length === 1) setMedico(String(m[0].id)); })
      .catch((e) => { setMedicos([]); console.error('puntos_recetario:', e?.message ?? e); });
  }, []);

  const cargarLista = useCallback(() => {
    const hasta = hoySV();
    fetchRecetasMedicas(periodo === 'hoy' ? hasta : `${mesSV()}-01`, hasta)
      .then((r) => setLista(Array.isArray(r) ? r : []))
      .catch((e) => console.error('puntos_receta_lista:', e?.message ?? e));
  }, [periodo]);
  useEffect(() => { cargarLista(); }, [cargarLista]);

  const buscar = async () => {
    if (!numero.trim()) return;
    setOcupado(true); setElegida(null); setFotos([]);
    try {
      const filas = (await buscarVentaParaReceta(numero.trim())) ?? [];
      setVentas(filas);
      const posibles = filas.filter((v) => !v.no_se_puede);
      if (filas.length === 1 && posibles.length === 1) setElegida(posibles[0]);
    } catch (e) {
      fallo('No se pudo buscar', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };

  const asignar = async () => {
    if (!elegida || !medico || !fotos[0]) return;
    setOcupado(true); trabajando('Asignando…');
    try {
      const f = fotos[0];
      const datos = await (await fetch(f.uri)).arrayBuffer();
      const fotoUrl = await subirFotoDeDesprendible(datos, elegida.branch_id ?? miSala, { nombre: f.nombre, tipo: f.tipo });
      const r = await asignarRecetaMedica(
        { invoiceId: elegida.invoice_id, recetarioId: Number(medico), fotoUrl },
        { ticket: elegida.correlativo, cliente: elegida.cliente },
      );
      listo('Doble punto asignado', `${elegida.cliente} recibió ${pts(r?.puntos)} puntos más. Ahora tiene ${pts(r?.saldo)}.`);
      setNumero(''); setVentas(null); setElegida(null); setFotos([]);
      cargarLista();
    } catch (e) {
      fallo('No se pudo asignar', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };

  const verFoto = async (url) => {
    const firmada = await getSignedFileUrl(url);
    if (firmada) Linking.openURL(firmada).catch(() => {});
  };

  const opcionesMedico = useMemo(() => (medicos ?? []).map((m) => ({ id: String(m.id), label: m.nombre })), [medicos]);
  const vigentes = lista.filter((r) => !r.revertida_el);
  const sinMedicos = medicos !== null && medicos.length === 0;

  return (
    <View style={{ marginHorizontal: 16, gap: 14 }}>
      <Seccion titulo="Dar doble punto por receta"
        pie="Quita el desprendible de la receta y anótale el número del ticket. El cliente recibe los mismos puntos de su compra otra vez.">
        {sinMedicos ? <Aviso tono="cuidado" texto="Aún no hay médicos registrados para el doble punto. Pídele a Soporte que lo agregue." /> : null}
        <Campo multiline={false} value={numero} onChangeText={(t) => setNumero(t.slice(0, 30))}
          placeholder="Número de ticket" keyboardType="number-pad" onSubmitEditing={buscar} />
        <BotonGrande texto={ocupado && !elegida ? 'Buscando…' : 'Buscar'} borde onPress={buscar} deshabilitado={!numero.trim() || ocupado} />
        {ventas && ventas.length === 0
          ? <Aviso texto="No hay una venta de hoy con ese número. Revisa el número o espera un minuto si acabas de cobrarla." />
          : null}
      </Seccion>

      {(ventas ?? []).map((v) => {
        const esta = elegida?.invoice_id === v.invoice_id;
        return (
          <Seccion key={v.invoice_id} titulo={`Ticket ${numeroDeTicket(v.correlativo)} · ${v.sucursal ?? '—'}`}>
            <Dato primero rotulo="Cliente" valor={v.cliente ?? 'Sin cliente'} fuerte />
            <Dato rotulo="Hora" valor={hora12(v.hora)} />
            <Dato rotulo="Total" valor={formatMoney(v.total)} />
            {v.puntos_venta != null ? <Dato rotulo="Ganó" valor={`${pts(v.puntos_venta)} puntos`} /> : null}
            {v.no_se_puede ? <Aviso tono="cuidado" texto={v.no_se_puede} />
              : !esta ? <BotonGrande texto="Elegir esta venta" borde onPress={() => { setElegida(v); setFotos([]); }} /> : null}
            {esta ? (
              <View style={{ gap: 10 }}>
                <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>¿De qué médico es la receta?</Text>
                <Opciones opciones={opcionesMedico} valor={medico} onCambiar={setMedico} />
                <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Foto del desprendible, con el número del ticket escrito</Text>
                <Fotos fotos={fotos} onCambiar={setFotos} max={1} documento />
                <BotonGrande texto={`Dar ${pts(v.puntos_venta)} puntos más`} color={MARCA.verde}
                  onPress={asignar} deshabilitado={!medico || !fotos[0] || ocupado} />
              </View>
            ) : null}
          </Seccion>
        );
      })}

      <Seccion titulo="Ver">
        <Opciones opciones={[{ id: 'hoy', label: 'Hoy' }, { id: 'mes', label: 'Este mes' }]} valor={periodo} onCambiar={setPeriodo} />
      </Seccion>
      <Seccion titulo="Recetas con doble punto"
        pie={`${pts(vigentes.length)} recetas · ${pts(vigentes.reduce((s, r) => s + (Number(r.puntos) || 0), 0))} puntos dados · ${formatMoney(vigentes.reduce((s, r) => s + (Number(r.total) || 0), 0))} vendido`}>
        {lista.length === 0
          ? <Aviso texto={periodo === 'hoy' ? 'Hoy no se ha asignado ninguna.' : 'Este mes no se ha asignado ninguna.'} />
          : lista.map((r, i) => (
            <View key={r.id} style={{ gap: 4, paddingTop: i ? 10 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
              <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>
                {r.cliente ?? '—'} · {r.revertida_el ? 'venta anulada' : `+${pts(r.puntos)}`}
              </Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                {fechaHora12(r.created_at)} · Ticket {numeroDeTicket(r.correlativo)} · {r.sucursal ?? '—'} · {r.medico}
                {r.asignado_por ? ` · ${shortEmployeeName({ name: r.asignado_por })}` : ''}
              </Text>
              <Text onPress={() => verFoto(r.foto_url)} style={{ color: colorSistema.acento, fontSize: 14, fontWeight: '600' }}>Ver foto</Text>
            </View>
          ))}
      </Seccion>
    </View>
  );
}
