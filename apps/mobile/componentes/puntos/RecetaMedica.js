// El doble punto por receta médica, NATIVO — `puntos/RecetaMedica` del portal
// (2026-12-08). La caja elige la venta de HOY de la lista de su sucursal y le
// toma la foto a la receta con el desprendible: el cliente recibe los mismos
// puntos de su compra otra vez. Por ahora el recetario vale en una sucursal
// (`puntos_recetario.branch_id`, La Popular); en otra se dice dónde vale.
// Abajo, las de hoy o del mes, con quién las asignó. Las reglas (una vez por
// venta, sólo hoy, la venta con puntos, la sucursal) las decide la base
// (`puntos_receta_asignar`).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { useAuth } from '@nucleo/context/AuthContext';
import {
  asignarRecetaMedica, fetchRecetarios, fetchRecetasMedicas, fetchVentasParaReceta, subirFotoDeDesprendible,
} from '@nucleo/data/puntos';
import { puntosTexto } from '@nucleo/utils/puntosTexto';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { hora12, fechaHora12 } from '@nucleo/utils/hora';
import { hoySV, mesSV } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { tokenMatch } from '@nucleo/utils/searchUtils';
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
  const [ventas, setVentas] = useState(null);
  const [filtro, setFiltro] = useState('');
  const [elegida, setElegida] = useState(null);
  const [medico, setMedico] = useState(null);
  const [fotos, setFotos] = useState([]);
  const [ocupado, setOcupado] = useState(false);
  const [periodo, setPeriodo] = useState('hoy');
  const [lista, setLista] = useState([]);

  useEffect(() => {
    fetchRecetarios()
      .then(setMedicos)
      .catch((e) => { setMedicos([]); console.error('puntos_recetario:', e?.message ?? e); });
  }, []);

  const valeAqui = (r) => r.branch_id == null || Number(r.branch_id) === Number(miSala);
  const medicosDeSala = (medicos ?? []).filter(valeAqui);
  const sala = miSala != null && medicosDeSala.length > 0 ? miSala : null;
  const medicoElegido = medico ?? (medicosDeSala.length === 1 ? String(medicosDeSala[0].id) : null);
  const dondeVale = [...new Set((medicos ?? []).map((r) => r.sucursal).filter(Boolean))].join(' y ');

  const cargarVentas = useCallback(() => {
    if (!sala) return;
    fetchVentasParaReceta(sala)
      .then((r) => setVentas(Array.isArray(r) ? r : []))
      .catch((e) => { setVentas([]); fallo('No se pudo cargar', mensajeAmigable(e)); });
  }, [sala]);
  useEffect(() => { cargarVentas(); }, [cargarVentas]);

  const cargarLista = useCallback(() => {
    const hasta = hoySV();
    fetchRecetasMedicas(periodo === 'hoy' ? hasta : `${mesSV()}-01`, hasta)
      .then((r) => setLista(Array.isArray(r) ? r : []))
      .catch((e) => console.error('puntos_receta_lista:', e?.message ?? e));
  }, [periodo]);
  useEffect(() => { cargarLista(); }, [cargarLista]);

  const ventasVisibles = useMemo(() => {
    const q = filtro.trim();
    return (ventas ?? []).filter((v) => !q || tokenMatch(q, v.cliente, numeroDeTicket(v.correlativo)));
  }, [ventas, filtro]);

  const asignar = async () => {
    if (!elegida || !medicoElegido || !fotos[0]) return;
    setOcupado(true); trabajando('Asignando…');
    try {
      const f = fotos[0];
      const datos = await (await fetch(f.uri)).arrayBuffer();
      const fotoUrl = await subirFotoDeDesprendible(datos, elegida.branch_id ?? sala, { nombre: f.nombre, tipo: f.tipo });
      const r = await asignarRecetaMedica(
        { invoiceId: elegida.invoice_id, recetarioId: Number(medicoElegido), fotoUrl },
        { ticket: elegida.correlativo, cliente: elegida.cliente },
      );
      listo('Doble punto asignado', `${elegida.cliente} recibió ${pts(r?.puntos)} puntos más. Ahora tiene ${pts(r?.saldo)}.`);
      setElegida(null); setFotos([]);
      cargarVentas();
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

  const opcionesMedico = medicosDeSala.map((m) => ({ id: String(m.id), label: m.nombre }));
  const vigentes = lista.filter((r) => !r.revertida_el);
  const sinMedicos = medicos !== null && medicos.length === 0;

  return (
    <View style={{ marginHorizontal: 16, gap: 14 }}>
      <Seccion titulo="Dar doble punto por receta"
        pie="Elige la venta, toma la foto de la receta con su desprendible y confírmalo. El cliente recibe los mismos puntos de su compra otra vez.">
        {sinMedicos ? <Aviso tono="cuidado" texto="Aún no hay médicos registrados para el doble punto. Pídele a Soporte que lo agregue." /> : null}
        {!sinMedicos && medicos !== null && !sala
          ? <Aviso texto={`Por ahora el doble punto por receta solo está en ${dondeVale || 'otra sucursal'}.`} />
          : null}
        {sala && !elegida ? (
          <Campo multiline={false} value={filtro} onChangeText={(t) => setFiltro(t.slice(0, 60))}
            placeholder="Buscar por cliente o ticket" />
        ) : null}
      </Seccion>

      {elegida ? (
        <Seccion titulo={`Ticket ${numeroDeTicket(elegida.correlativo)}`}>
          <Dato primero rotulo="Cliente" valor={elegida.cliente ?? '—'} fuerte />
          <Dato rotulo="Hora" valor={hora12(elegida.hora)} />
          <Dato rotulo="Total" valor={formatMoney(elegida.total)} />
          {medicosDeSala.length > 1 ? (
            <>
              <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>¿De qué médico es la receta?</Text>
              <Opciones opciones={opcionesMedico} valor={medicoElegido} onCambiar={setMedico} />
            </>
          ) : <Dato rotulo="Médico" valor={medicosDeSala[0]?.nombre ?? '—'} />}
          <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Foto de la receta con el desprendible</Text>
          <Fotos fotos={fotos} onCambiar={setFotos} max={1} documento />
          <BotonGrande texto={`Dar ${pts(elegida.puntos_venta)} puntos más`} color={MARCA.verde}
            onPress={asignar} deshabilitado={!medicoElegido || !fotos[0] || ocupado} />
          <BotonGrande texto="Cambiar venta" borde onPress={() => { setElegida(null); setFotos([]); }} deshabilitado={ocupado} />
        </Seccion>
      ) : null}

      {sala && !elegida ? (
        <Seccion titulo="Ventas de hoy">
          {ventas === null ? <Aviso texto="Cargando…" />
            : ventasVisibles.length === 0 ? <Aviso texto={filtro.trim() ? 'Sin coincidencias.' : 'Hoy todavía no hay ventas en esta sucursal.'} />
            : ventasVisibles.map((v, i) => (
              <Pressable key={v.invoice_id} disabled={!!v.no_se_puede}
                onPress={() => { setElegida(v); setFotos([]); }}
                style={({ pressed }) => ({
                  gap: 2, minHeight: 44, paddingTop: i ? 10 : 0, opacity: pressed ? 0.6 : 1,
                  borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador,
                })}>
                <Text style={{ color: v.no_se_puede ? colorSistema.texto2 : colorSistema.texto, fontSize: 15, fontWeight: '700' }}>
                  {v.cliente ?? 'Sin cliente'}
                </Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                  {hora12(v.hora)} · Ticket {numeroDeTicket(v.correlativo)} · {formatMoney(v.total)}
                  {' · '}{v.no_se_puede ?? `${pts(v.puntos_venta)} puntos`}
                </Text>
              </Pressable>
            ))}
          <BotonGrande texto="Actualizar" borde onPress={() => { setVentas(null); cargarVentas(); }} />
        </Seccion>
      ) : null}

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
