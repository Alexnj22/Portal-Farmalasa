// Nueva solicitud — Ajuste de inventario, NATIVO. Hace lo que el portal hace en
// `WidgetInventoryMovement.jsx`, con las reglas del núcleo
// (`utils/ajusteInventario`) y sus mismas lecturas (`data/inventoryMovements`):
//
//   1. Qué se hace: vencimiento, descarte, daño, consumo interno o carga.
//   2. Qué productos: se buscan (al descargar, sólo los que la sala tiene), se
//      elige presentación, cantidad y lote —al descargar, de los lotes que hay;
//      al cargar, se escribe con su vencimiento— y se agregan a la lista.
//      `problemasDeLinea` decide qué le falta a cada renglón.
//   3. Por qué: motivo de la lista (descarte y consumo interno), la causa por
//      escrito cuando no hay lista o es «Otro», y fotos si es dañado, vencido o llegó en mal estado.
//
// Si la sala está contando inventario, no se puede ajustar (lo frena también
// la base). A Supervisión le avisa la base. Guarda borrador: la sesión se
// cierra sola y un ajuste de veinte renglones no se puede perder.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { buscarConExistencia, buscarEnCatalogo, fetchLotesDeProducto, fetchPerecederos, fetchPresentaciones, fetchSucursalEnConteo, insertMovimientoInventario, corregirLotesDeCaja, fetchProveedoresParaEntrega } from '@nucleo/data/inventoryMovements';
import { BUCKET_EVIDENCIA, cajaQuePide, causaObligatoria, llevaControlDeLote, lotesParaDescargar, MAX_FOTOS_AJUSTE, MOTIVOS_AJUSTE, OPERACIONES_AJUSTE, operacionesDeAjuste, pideProveedor, fotoDeAjuste, problemasDeLinea, puedeTraerOtroLote, repartirEnLotes, solicitudDeAjuste, tieneAreaDeVencidos, ubicacionDeAjuste } from '@nucleo/utils/ajusteInventario';
import { fetchExigenciasDe } from '@nucleo/data/traslados';
import { venceNormal } from '@nucleo/utils/cobroDeAplicacion';
import LoteDeLaCaja, { LOTE_DE_CAJA_VACIO } from '../../componentes/LoteDeLaCaja';
import { supervisorQueResuelve } from '@nucleo/utils/aprobadorOperativo';
import { BRANCH_A_ERP, ERP_ORDEN, ERP_UBICACION_POR_SUCURSAL } from '@nucleo/constants/erp';
import { clearDraft, loadDraft, saveDraft } from '@nucleo/utils/draftUtils';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { useBusqueda } from '@nucleo/hooks/useBusqueda';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { salaDelUsuario } from '@nucleo/utils/salaDelUsuario';
import { Aviso, BotonGrande, Campo, Opciones, Seccion } from '../../componentes/formulario/Piezas';
import Fotos, { subirFotos } from '../../componentes/formulario/Fotos';
import { MenuDeFiltros } from '../../componentes/Filtros';
import { Chip } from '../../componentes/inicio/Widget';
import Vidrio from '../../componentes/Vidrio';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { MARCA, tintaSobre } from '../../componentes/inicio/marca';
import { fallo, listo, trabajando } from '../../componentes/Progreso';

const TONO = { peligro: MARCA.rojo, aviso: MARCA.ambar, dano: MARCA.rosa, interno: MARCA.violeta, exito: MARCA.verde, get marca() { return MARCA.azul; } };
const FALTA = {
  cantidad: 'la cantidad', 'sin existencia': 'no alcanza la existencia', lote: 'el lote', vence: 'el vencimiento',
  'lote de la caja': 'el lote y vencimiento de la caja', 'vence de la caja': 'el vencimiento de la caja',
};

// El vencimiento de una carga es MES y año (2026-11-13): se escribe MM/AAAA y
// viaja como el día 1. Lo incompleto se guarda tal cual y la regla lo marca.
const venceAPantalla = (v) => { const m = /^(\d{4})-(\d{2})/.exec(String(v || '')); return m ? `${m[2]}/${m[1]}` : String(v || ''); };
const venceAGuardado = (t) => {
  const limpio = String(t).replace(/[^\d/]/g, '').slice(0, 7);
  const v = venceNormal(limpio);
  return /^\d{4}-\d{2}$/.test(v) ? `${v}-01` : limpio;
};
let contador = 0;

function Pastilla({ texto, activa, onPress }) {
  return (
    <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); onPress(); }}>
      <View style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, backgroundColor: activa ? MARCA.azulClaro : 'rgba(127,127,127,0.2)' }}>
        <Text style={{ color: activa ? tintaSobre(MARCA.azulClaro) : colorSistema.texto, fontSize: 14, fontWeight: '600' }}>{texto}</Text>
      </View>
    </Pressable>
  );
}

export default function Ajuste() {
  const { user, getScope } = useAuth();
  const sucursales = useStaffStore((s) => s.branches);
  const empleados = useStaffStore((s) => s.employees);
  const todas = getScope?.('dash_inv_movement') === 'ALL';
  const propia = String(salaDelUsuario(user) ?? '');
  const salasErp = useMemo(() => ERP_ORDEN.map((erp) => Object.entries(BRANCH_A_ERP).find(([, e]) => e === erp)?.[0]).filter(Boolean), []);
  const [salaElegida, setSala] = useState(BRANCH_A_ERP[propia] != null ? propia : salasErp[0]);
  const branchId = todas ? salaElegida : propia;
  const erpSucursalId = BRANCH_A_ERP[branchId] ?? null;
  const erpUbicacionId = erpSucursalId != null ? ERP_UBICACION_POR_SUCURSAL[erpSucursalId] : null;
  const nombreSala = (sucursales || []).find((b) => String(b.id) === String(branchId))?.name ?? '';
  const claveBorrador = `ajuste_inv_${erpSucursalId}`;

  const [opKey, setOpKey] = useState(null);
  const [lineas, setLineas] = useState([]);
  const [motivo, setMotivo] = useState(null);
  const [causa, setCausa] = useState('');
  const [fotos, setFotos] = useState([]);
  const [enConteo, setEnConteo] = useState(null);
  const [texto, setTexto, aplicado] = useBusqueda();
  const [candidatos, setCandidatos] = useState([]);
  const [presPorProducto, setPres] = useState(new Map());
  const [perecederos, setPerecederos] = useState(new Set());
  const [lotesPorProducto, setLotes] = useState(new Map());
  const extraPorProducto = useRef(new Map());
  const unidadesPorProducto = useRef(new Map());
  const [borrador, setBorrador] = useState(null);
  const [enviando, setEnviando] = useState(false);
  // Bodega descarta también desde su área de vencidos (portal:
  // `WidgetInventoryMovement` › `desdeVencidos`). Una solicitud, un lugar.
  const [desdeVencidos, setDesdeVencidos] = useState(false);
  // «Entregar al proveedor» (sólo Bodega; portal: `WidgetInventoryMovement`).
  const [proveedor, setProveedor] = useState(null);
  const [proveedores, setProveedores] = useState([]);
  const [buscaProveedor, setBuscaProveedor] = useState('');

  const op = OPERACIONES_AJUSTE.find((o) => o.key === opKey);
  const conProveedor = pideProveedor(opKey);
  useEffect(() => {
    if (!conProveedor || proveedores.length) return undefined;
    let vivo = true;
    fetchProveedoresParaEntrega().then(({ proveedores: ps }) => { if (vivo) setProveedores(ps); });
    return () => { vivo = false; };
  }, [conProveedor, proveedores.length]);
  const proveedoresVistos = useMemo(() => {
    const q = buscaProveedor.trim().toLowerCase();
    const lista = q ? proveedores.filter((p) => String(p.nombre ?? '').toLowerCase().includes(q)) : [];
    const sel = proveedor && !lista.some((p) => p.nit === proveedor.nit) ? [proveedor] : [];
    return [...sel, ...lista].slice(0, 6);
  }, [proveedores, buscaProveedor, proveedor]);
  const esCarga = op?.movimiento === 'CARGA';
  const motivos = opKey ? MOTIVOS_AJUSTE[opKey] : null;
  const textoFoto = fotoDeAjuste(opKey, motivo, { erpSucursalId });
  const pideFoto = !!textoFoto;
  const conAreaDeVencidos = !!op && !esCarga && tieneAreaDeVencidos(erpSucursalId);
  const deVencidos = conAreaDeVencidos && desdeVencidos;
  const ubicacion = deVencidos ? ubicacionDeAjuste(erpSucursalId, { desdeVencidos: true }) : erpUbicacionId;
  // Cambiar de lugar vacía lo armado: los lotes de uno no son los del otro.
  const cambiarOrigen = (v) => {
    const sig = v === 'vencidos';
    if (sig === desdeVencidos) return;
    setDesdeVencidos(sig); setLineas([]); setBorrador(null); setCandidatos([]); setTexto('');
    setLotes(new Map()); extraPorProducto.current = new Map(); unidadesPorProducto.current = new Map();
  };
  useEffect(() => { if (!pideFoto && fotos.length) setFotos([]); }, [pideFoto, fotos.length]);

  // El borrador de la sala: al volver, se sigue donde se dejó.
  useEffect(() => {
    const b = loadDraft(claveBorrador);
    if (b?.opKey) { setOpKey(b.opKey); setLineas(b.lineas || []); setCausa(b.causa || ''); setMotivo(b.motivo || null); setDesdeVencidos(!!b.desdeVencidos); setProveedor(b.proveedor?.nit ? b.proveedor : null); }
  }, [claveBorrador]);
  useEffect(() => {
    if (!opKey) return undefined;
    const t = setTimeout(() => saveDraft(claveBorrador, { opKey, lineas, causa, motivo, desdeVencidos, proveedor }), 800);
    return () => clearTimeout(t);
  }, [claveBorrador, opKey, lineas, causa, motivo, desdeVencidos, proveedor]);

  // El freno es por PRODUCTO (2026-10-15): `en_conteo` = la sala entera
  // frenada (conteo abierto sin renglones); `productos` = los que se cuentan.
  useEffect(() => { fetchSucursalEnConteo(branchId).then(setEnConteo); }, [branchId]);
  const enElConteo = useMemo(() => new Set(enConteo?.productos ?? []), [enConteo]);

  useEffect(() => {
    const q = aplicado.trim();
    if (!op || q.length < 2) { setCandidatos([]); return undefined; }
    let vivo = true;
    (esCarga ? buscarEnCatalogo : buscarConExistencia)({ erpSucursalId, texto: q, vencidos: deVencidos }).then((r) => {
      if (!vivo) return;
      const vistos = new Set();
      setCandidatos((r.filas ?? []).filter((f) => (vistos.has(f.erp_product_id) ? false : vistos.add(f.erp_product_id))));
    });
    return () => { vivo = false; };
  }, [aplicado, op, esCarga, erpSucursalId, deVencidos]);

  useEffect(() => {
    const ids = candidatos.map((f) => f.erp_product_id);
    if (!ids.length) return;
    Promise.all([fetchPresentaciones(ids), fetchPerecederos(ids)]).then(([p, per]) => {
      if (!p.error) setPres(p.porProducto);
      if (!per.error) setPerecederos(per.perecederos);
    });
  }, [candidatos]);

  const abrirBorrador = useCallback(async (fila) => {
    const pres = presPorProducto.get(fila.erp_product_id) ?? [];
    const unidad = pres.find((p) => p.factor === 1) ?? pres[0];
    setBorrador({ erp_product_id: fila.erp_product_id, descripcion: fila.descripcion, tipo: unidad?.tipo ?? 'UNIDAD', factor: unidad?.factor ?? 1,
      // Las unidades de la sala salen de TODAS las filas del producto (las trae
      // `fetchLotesDeProducto`), no de los candidatos: el buscador deja una
      // fila por producto y TEGADERM con 7 sueltas + una caja de 8 decía «7».
      cantidad: '', unidadesEnSala: esCarga ? null : (unidadesPorProducto.current.get(fila.erp_product_id) ?? null),
      lote: '', vence: '', regulado: fila.regulado ?? null,
      // Al descargar, lo que no trae lote o fecha lo dice la caja (`cajaQuePide`).
      exige: esCarga ? undefined : null, sinLote: 0, conVence: null, caja: null,
      ...(extraPorProducto.current.get(fila.erp_product_id) ?? {}) });
    const mismo = (b) => b && b.erp_product_id === fila.erp_product_id;
    if (!esCarga) {
      fetchExigenciasDe([fila.erp_product_id]).then((m) => {
        const exige = m.get(Number(fila.erp_product_id)) ?? { regulado: false, perecedero: false };
        setBorrador((b) => (mismo(b) ? { ...b, exige } : b));
      });
    }
    if (!lotesPorProducto.has(fila.erp_product_id)) {
      const { lotes, unidades, sinLote, conVence } = await fetchLotesDeProducto({ erpProductId: fila.erp_product_id, erpSucursalId, vencidos: deVencidos });
      unidadesPorProducto.current.set(fila.erp_product_id, unidades ?? null);
      const extra = { sinLote: sinLote ?? 0, conVence: conVence ?? null };
      extraPorProducto.current.set(fila.erp_product_id, extra);
      if (!esCarga) setBorrador((b) => (mismo(b) ? { ...b, unidadesEnSala: unidades ?? null, ...extra } : b));
      setLotes((m) => new Map(m).set(fila.erp_product_id, lotes));
    }
  }, [presPorProducto, lotesPorProducto, erpSucursalId, esCarga, deVencidos]);

  const lotesBorrador = borrador ? lotesPorProducto.get(borrador.erp_product_id) : null;
  const opcionesLote = esCarga || !borrador ? (lotesBorrador || [])
    : lotesParaDescargar(lotesBorrador, { regulado: borrador.exige?.regulado, sinLote: borrador.sinLote });
  const pideCaja = borrador ? cajaQuePide(borrador, { esCarga }) : null;
  const faltaBorrador = !borrador || lotesBorrador === undefined || borrador.exige === null ? ['cargando'] : problemasDeLinea(borrador, {
    llevaLote: llevaControlDeLote(borrador, { esCarga, lotes: lotesBorrador }), esCarga, esPerecedero: perecederos.has(borrador.erp_product_id),
  });
  const loteRepetido = !!borrador && lineas.some((l) => l.erp_product_id === borrador.erp_product_id && String(l.lote).trim() === String(borrador.lote).trim());

  // El lote elegido no alcanza: se propone el reparto y se confirma con un
  // toque (portal: `WidgetInventoryMovement` › `reparto`, 2026-11-30).
  const reparto = !esCarga && borrador && !loteRepetido && faltaBorrador.includes('sin existencia')
    ? repartirEnLotes(borrador, opcionesLote, {
      yaUsados: lineas.filter((l) => l.erp_product_id === borrador.erp_product_id).map((l) => `${l.lote}|${l.vence ?? ''}`),
    })
    : null;
  const repartir = () => {
    if (!reparto) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setLineas((l) => [...l, ...reparto.map((p) => ({
      id: `l${++contador}`, ...borrador, lote: p.lote, vence: p.vence, cantidad: String(p.cantidad),
      unidadesDelLote: p.unidadesDelLote, otroLote: null,
    }))]);
    setBorrador(null); setTexto('');
  };

  const agregar = () => {
    if (faltaBorrador.length || loteRepetido) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setLineas((l) => [...l, { id: `l${++contador}`, ...borrador }]);
    setBorrador(null); setTexto('');
  };

  const lineasEnConteo = lineas.filter((l) => enElConteo.has(l.erp_product_id));
  const puedeEnviar = lineas.length > 0 && !lineasEnConteo.length && (!motivos || !!motivo) && (!causaObligatoria(opKey, motivo) || causa.trim())
    && (!pideFoto || fotos.length > 0) && (!conProveedor || !!proveedor?.nit) && erpSucursalId != null && ubicacion != null;

  const enviar = async () => {
    setEnviando(true); trabajando(fotos.length ? 'Subiendo las fotos…' : 'Enviando la solicitud…');
    try {
      const evidencia = fotos.length ? await subirFotos(fotos, { bucket: BUCKET_EVIDENCIA, carpeta: `${branchId ?? 'sin-sala'}/${user?.id ?? 'anon'}` }) : [];
      // La caja que trae otro lote: se corrige el inventario ANTES de crear la
      // solicitud (portal: `WidgetInventoryMovement` › `enviar`).
      const corr = await corregirLotesDeCaja({ erpSucursalId, lineas, etiqueta: op.label });
      setLineas(corr.lineas);
      if (corr.error) throw new Error(corr.error);
      const aprobador = supervisorQueResuelve(empleados || []);
      const { error } = await insertMovimientoInventario(solicitudDeAjuste({
        op, motivo, causa, evidencia, lineas: corr.lineas, usuarioId: user?.id, aprobador, desdeVencidos: deVencidos, proveedor,
        sala: { branchId, nombre: nombreSala, erpSucursalId, erpUbicacionId: ubicacion },
      }), { lineas: lineas.length, fotos: evidencia.length });
      if (error) throw error;
      clearDraft(claveBorrador);
      listo('Solicitud enviada', `La revisa ${aprobador ? shortEmployeeName(aprobador) : 'un supervisor o administrador'}. El inventario cambia cuando la aprueben.`);
      router.dismissTo('/solicitudes');
    } catch (e) {
      fallo('No se pudo enviar', String(e?.message ?? '').includes('row-level security') ? 'No tienes permiso para crear solicitudes de inventario.' : (e?.message || 'Inténtalo de nuevo.'));
    } finally {
      setEnviando(false);
    }
  };

  const grupos = todas ? [{ id: 'sala', titulo: 'Sucursal', activa: salaElegida, porDefecto: salaElegida, onCambiar: (v) => { setSala(v); setLineas([]); },
    opciones: salasErp.map((id) => ({ id: String(id), label: (sucursales || []).find((b) => String(b.id) === String(id))?.name ?? `Sala ${id}` })) }] : [];

  // ── Paso 1 ──
  if (!op) {
    return (
      <>
        <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Ajuste de inventario', headerLargeTitle: true }} />
        {todas ? <MenuDeFiltros grupos={grupos} /> : null}
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic">
          <Text style={{ color: colorSistema.texto2, fontSize: 14, marginHorizontal: 4 }}>{nombreSala} · ¿qué vas a hacer?</Text>
          {enConteo?.en_conteo ? <Aviso tono="freno" texto={`Hay un conteo de inventario abierto en ${enConteo.sala ?? 'la sucursal'}. Mientras se cuenta, no se puede cargar ni descargar producto.`} /> : null}
          {operacionesDeAjuste(erpSucursalId).map((o) => (
            <Pressable key={o.key} disabled={!!enConteo?.en_conteo} onPress={() => { Haptics.selectionAsync().catch(() => {}); setOpKey(o.key); }}
              style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }], opacity: enConteo?.en_conteo ? 0.4 : 1 })}>
              <Vidrio radio={20} interactivo>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 13 }}>
                  <Chip icono={o.icono} color={TONO[o.tono]} tamano={36} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{o.label}</Text>
                    <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{o.desc}</Text>
                  </View>
                  <Text style={{ color: colorSistema.texto2, fontSize: 20, fontWeight: '300' }}>›</Text>
                </View>
              </Vidrio>
            </Pressable>
          ))}
          {/* Directo, sin solicitud: no cambia unidades (portal: «Corregir lote o
              vencimiento» dentro del Ajuste, `CorregirLoteSala`). */}
          {erpSucursalId != null ? (
            <Pressable disabled={!!enConteo?.en_conteo}
              onPress={() => { Haptics.selectionAsync().catch(() => {}); router.push({ pathname: '/corregir-lote', params: { sala: String(branchId) } }); }}
              style={({ pressed }) => ({ transform: [{ scale: pressed ? 0.98 : 1 }], opacity: enConteo?.en_conteo ? 0.4 : 1 })}>
              <Vidrio radio={20} interactivo>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 13 }}>
                  <Chip icono="CalendarClock" color={MARCA.azulClaro} tamano={36} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>Corregir lote o vencimiento</Text>
                    <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Las mismas unidades, con el lote o la fecha correcta. Sin aprobación</Text>
                  </View>
                  <Text style={{ color: colorSistema.texto2, fontSize: 20, fontWeight: '300' }}>›</Text>
                </View>
              </Vidrio>
            </Pressable>
          ) : null}
        </ScrollView>
      </>
    );
  }

  // ── Pasos 2 y 3 ──
  const pres = borrador ? (presPorProducto.get(borrador.erp_product_id) ?? []) : [];
  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: op.label }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets keyboardDismissMode="interactive">
          <Pressable onPress={() => { setOpKey(null); setLineas([]); setMotivo(null); setDesdeVencidos(false); setProveedor(null); setBuscaProveedor(''); clearDraft(claveBorrador); }}>
            <Text style={{ color: colorSistema.acento, fontSize: 15, marginHorizontal: 4 }}>‹ Cambiar lo que vas a hacer</Text>
          </Pressable>

          {/* De dónde sale: sólo Bodega, que tiene área de vencidos. */}
          {conAreaDeVencidos ? (
            <Seccion titulo="Sale de">
              <Opciones opciones={[{ id: 'existencia', label: 'Existencia' }, { id: 'vencidos', label: 'Área de vencidos' }]}
                valor={deVencidos ? 'vencidos' : 'existencia'} onCambiar={cambiarOrigen} />
              {lineas.length ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Si cambias de lugar, se vacía la solicitud.</Text> : null}
            </Seccion>
          ) : null}

          {/* Lo que va */}
          {lineas.length ? (
            <Seccion titulo={`Lo que va · ${lineas.length}`}>
              {lineas.map((l, i) => (
                <View key={l.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: i ? 9 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }} numberOfLines={2}>{l.descripcion}</Text>
                    <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{l.cantidad} {l.tipo}{l.lote ? ` · lote ${l.lote}` : ''}{l.vence ? ` · vence ${fechaNumerica(l.vence, { anio: 'corto' })}` : ''}{l.otroLote?.envio ? ` · la caja trae ${l.otroLote.envio.lote}` : ''}</Text>
                  </View>
                  <Pressable onPress={() => setLineas((x) => x.filter((y) => y.id !== l.id))} hitSlop={8}>
                    <Text style={{ color: MARCA.rojo, fontSize: 14, fontWeight: '600' }}>Quitar</Text>
                  </Pressable>
                </View>
              ))}
            </Seccion>
          ) : null}

          {/* Agregar un producto */}
          {!borrador ? (
            <Seccion titulo={lineas.length ? 'Agregar otro producto' : 'Producto'}>
              <Campo multiline={false} value={texto} onChangeText={setTexto} placeholder={esCarga ? 'Busca en el catálogo' : 'Busca en lo que tiene la sucursal'} autoCorrect={false} />
              {enConteo?.conteo_abierto ? <Aviso tono="cuidado" texto="Hay un conteo abierto en la sucursal. Lo que se está contando no se puede agregar." /> : null}
              {candidatos.slice(0, 12).map((f) => {
                const contando = enElConteo.has(f.erp_product_id);
                return (
                  <Pressable key={f.erp_product_id} disabled={contando} onPress={() => abrirBorrador(f)}
                    style={({ pressed }) => ({ flexDirection: 'row', gap: 10, paddingTop: 9, borderTopWidth: 0.5, borderTopColor: colorSistema.separador, opacity: contando ? 0.4 : pressed ? 0.6 : 1 })}>
                    <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15 }} numberOfLines={2}>{f.descripcion}</Text>
                    {contando ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>se está contando</Text>
                      : f.cantidad != null ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{f.cantidad} en la sucursal</Text> : null}
                  </Pressable>
                );
              })}
            </Seccion>
          ) : (
            <Seccion titulo="Producto">
              <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{borrador.descripcion}</Text>
              {borrador.unidadesEnSala != null ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{borrador.unidadesEnSala} {borrador.unidadesEnSala === 1 ? 'unidad' : 'unidades'} en la sucursal</Text> : null}
              {pres.length > 1 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {pres.map((p) => <Pastilla key={p.tipo} texto={p.tipo} activa={borrador.tipo === p.tipo} onPress={() => setBorrador((b) => ({ ...b, tipo: p.tipo, factor: p.factor }))} />)}
                </View>
              ) : null}
              <Campo multiline={false} value={String(borrador.cantidad)} onChangeText={(t) => setBorrador((b) => ({ ...b, cantidad: t.replace(/\D/g, '') }))}
                placeholder={`Cantidad (${borrador.tipo})`} keyboardType="number-pad" />
              {!esCarga && opcionesLote.length ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Lote</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {opcionesLote.map((lt) => (
                      <Pastilla key={`${lt.lote}|${lt.vence}`} texto={lt.sinAsignar ? 'Sin lote asignado' : `${lt.lote}${lt.vence ? ` · ${fechaNumerica(lt.vence, { anio: 'corto' })}` : ''}`}
                        activa={borrador.lote === lt.lote && borrador.vence === (lt.vence ?? '')} onPress={() => setBorrador((b) => ({ ...b, lote: lt.lote, vence: lt.vence ?? '', otroLote: null, unidadesDelLote: esCarga ? null : (lt.unidades ?? null) }))} />
                    ))}
                  </View>
                </View>
              ) : null}
              {esCarga ? (
                <>
                  <Campo multiline={false} value={borrador.lote} onChangeText={(t) => setBorrador((b) => ({ ...b, lote: t.toUpperCase() }))} placeholder="Lote" autoCapitalize="characters" />
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 15 }}>Vence</Text>
                    <View style={{ width: 130 }}>
                      <Campo multiline={false} value={venceAPantalla(borrador.vence)} placeholder="MM/AAAA" keyboardType="numbers-and-punctuation"
                        accessibilityLabel="Vencimiento" onChangeText={(t) => setBorrador((b) => ({ ...b, vence: venceAGuardado(t) }))} />
                    </View>
                  </View>
                </>
              ) : null}
              {/* La caja trae un lote que no está (portal, 2026-11-30): se copia y al
                  enviar se corrige el inventario; la solicitud sale con ese lote. */}
              {puedeTraerOtroLote(borrador, { esCarga, desdeVencidos: deVencidos }) ? (borrador.otroLote ? (
                <View style={{ gap: 6 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 13, fontWeight: '600' }}>
                    {`Copia el lote y el vencimiento de la caja. Al enviar, esas unidades del lote ${borrador.lote} pasan en tu inventario al lote de la caja.`}
                  </Text>
                  <LoteDeLaCaja erpProductId={borrador.erp_product_id} producto={borrador.descripcion} valor={borrador.otroLote}
                    excluir={{ lote: borrador.lote, fecha: borrador.vence }} permitirOtraFecha
                    onChange={(otroLote) => setBorrador((b) => (b ? { ...b, otroLote } : b))} />
                  <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); setBorrador((b) => (b ? { ...b, otroLote: null } : b)); }}
                    accessibilityRole="button" style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
                    <Text style={{ color: colorSistema.texto2, fontSize: 14, fontWeight: '600' }}>{`Dejar el lote ${borrador.lote}`}</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); setBorrador((b) => (b ? { ...b, otroLote: LOTE_DE_CAJA_VACIO } : b)); }}
                  accessibilityRole="button" style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', transform: [{ scale: pressed ? 0.97 : 1 }] })}>
                  <Text style={{ color: MARCA.azulClaro, fontSize: 14, fontWeight: '700' }}>La caja trae otro lote</Text>
                </Pressable>
              )) : null}
              {pideCaja ? (
                <LoteDeLaCaja erpProductId={borrador.erp_product_id} producto={borrador.descripcion}
                  valor={borrador.caja ?? undefined} soloVence={pideCaja === 'vence'}
                  onChange={(caja) => setBorrador((b) => (b ? { ...b, caja } : b))} />
              ) : null}
              {faltaBorrador.length && faltaBorrador[0] !== 'cargando' && borrador.cantidad ? (
                <Aviso tono="cuidado" texto={`Falta: ${faltaBorrador.map((f) => FALTA[f] ?? f).join(', ')}.`} />
              ) : null}
              {loteRepetido ? <Aviso tono="cuidado" texto="Ese producto con ese lote ya está en la lista." /> : null}
              {reparto ? (
                <View style={{ gap: 8 }}>
                  <Aviso tono="info" texto={`Ese lote no alcanza. Se puede repartir así:\n${reparto.map((p) => `${p.cantidad} ${borrador.tipo} · ${p.lote}${p.vence ? ` · ${fechaNumerica(p.vence, { anio: 'corto' })}` : ''}`).join('\n')}`} />
                  <Pressable onPress={repartir} accessibilityRole="button"
                    style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', transform: [{ scale: pressed ? 0.97 : 1 }] })}>
                    <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '700' }}>Repartir en otros lotes</Text>
                  </Pressable>
                </View>
              ) : null}
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}><BotonGrande texto="Cancelar" color={colorSistema.texto2} borde onPress={() => setBorrador(null)} /></View>
                <View style={{ flex: 1 }}><BotonGrande texto="Agregar" color={MARCA.verde} deshabilitado={!!faltaBorrador.length || loteRepetido} onPress={agregar} /></View>
              </View>
            </Seccion>
          )}

          {/* A quién se entrega */}
          {conProveedor ? (
            <Seccion titulo="Proveedor (obligatorio)">
              <Campo multiline={false} value={buscaProveedor} onChangeText={setBuscaProveedor} placeholder="Escribe el nombre del proveedor" />
              {proveedoresVistos.length ? (
                <Opciones opciones={proveedoresVistos.map((p) => ({ id: p.nit, label: p.nombre }))} valor={proveedor?.nit ?? null}
                  onCambiar={(nit) => setProveedor(proveedoresVistos.find((p) => p.nit === nit) ?? null)} />
              ) : null}
            </Seccion>
          ) : null}

          {/* Por qué */}
          {motivos ? <Seccion titulo="Motivo"><Opciones opciones={motivos.map((m) => ({ id: m.value, label: m.label }))} valor={motivo} onCambiar={setMotivo} /></Seccion> : null}
          <Seccion titulo={causaObligatoria(opKey, motivo) ? 'Qué pasó (obligatorio)' : 'Qué pasó (opcional)'}>
            <Campo value={causa} onChangeText={setCausa} placeholder="Cuenta qué pasó" />
          </Seccion>
          {pideFoto ? <Seccion titulo={textoFoto.app}><Fotos fotos={fotos} onCambiar={setFotos} max={MAX_FOTOS_AJUSTE} /></Seccion> : null}

          {lineasEnConteo.length ? <Aviso tono="freno" texto={lineasEnConteo.length === 1 ? `${lineasEnConteo[0].descripcion} se está contando. Quítalo para enviar.` : `${lineasEnConteo.length} productos se están contando. Quítalos para enviar.`} /> : null}
          <BotonGrande texto={`Enviar solicitud${lineas.length ? ` · ${lineas.length}` : ''}`} color={esCarga ? MARCA.verde : MARCA.rojo}
            deshabilitado={enviando || !puedeEnviar || !!enConteo?.en_conteo} onPress={enviar} />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
