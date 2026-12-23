// Libro de compras completo, NATIVO — `LibroComprasCompletoView` para
// consultarlo: qué compró la farmacia de verdad en el mes (lo registrado más
// los documentos que llegaron del proveedor y nunca se registraron) y, en
// «Declarable», qué de eso puede reclamarse como crédito fiscal y por qué no
// cuenta lo que no cuenta. Tocar un documento que llegó por correo lo abre.
//
// Los totales salen del núcleo (`libroComprasCompleto`), los mismos del portal;
// los montos, sólo con `libro_compras_completo_ver_montos`. «Exportar CSV»
// comparte el MISMO archivo del portal (`csvDelLibroCompleto` /
// `csvDelDeclarable`, núcleo) con `libro_compras_completo_descargar`. Sin
// tope de filas: se pagina de 40 en 40. Exportar y abrir un documento se
// anotan en la bitácora con las mismas acciones y detalles del portal
// (`LIBRO_COMPRAS_COMPLETO_EXPORT`, `…_DECLARABLE_EXPORT`, `…_VER_DOCUMENTO`),
// y la búsqueda encuentra «repetido», el rótulo que esas filas llevan puesto.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fetchLibroComprasCompleto, fetchLibroComprasDeclarable } from '@nucleo/data/libroComprasCompleto';
import { csvDelDeclarable, csvDelLibroCompleto, filasDeLaPestana, totalesDeclarable, totalesDelLibro } from '@nucleo/utils/libroComprasCompleto';
import { compartirCsv } from '../componentes/fiscal/csv';
import { fallo } from '../componentes/Progreso';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto, mesSV, rangoDelMes } from '@nucleo/utils/fecha';
import { ordenDeSala } from '@nucleo/constants/erp';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import PasoDeMes from '../componentes/PasoDeMes';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Cargando, Vacio } from '../componentes/formulario/Piezas';
import { Pildora } from '../componentes/avisos/Piezas';
import Kpi, { FilaDeKpis } from '../componentes/inicio/Kpi';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';

import { mensajeSiHay } from '@nucleo/utils/errorMessages';
const PAGINA = 40;

export default function LibroComprasCompleto() {
  const { getScope, hasPermission } = useAuth();
  const sucursales = useStaffStore((s) => s.branches);
  const verMontos = hasPermission('libro_compras_completo_ver_montos');
  const puedeDescargar = hasPermission('libro_compras_completo_descargar');
  const todas = getScope?.('libro_compras_completo') === 'ALL';
  const [mes, setMes] = useState(mesSV);
  const [sala, setSala] = useState('ALL');
  const [pestana, setPestana] = useState('todos');
  const [texto, setTexto] = useState('');
  const [filas, setFilas] = useState(null);
  const [error, setError] = useState('');
  const [recargando, setRecargando] = useState(false);
  const esDecl = pestana === 'declarable';
  const [paginas, setPaginas] = useState(1);
  const m = (n) => (verMontos ? formatMoney(n || 0) : '—');

  const cargar = useCallback(async () => {
    setError('');
    const [desde, hasta] = rangoDelMes(mes);
    const data = esDecl ? await fetchLibroComprasDeclarable(desde, hasta) : await fetchLibroComprasCompleto(desde, hasta, sala === 'ALL' ? null : sala);
    if (data === null) { setError('No se pudo leer el libro.'); setFilas([]); } else setFilas(data);
  }, [mes, sala, esDecl]);
  useEffect(() => { setFilas(null); cargar(); }, [cargar]);
  useEffect(() => { setPaginas(1); }, [pestana, texto, mes, sala]);

  const t = useMemo(() => totalesDelLibro(filas), [filas]);
  const td = useMemo(() => (esDecl ? totalesDeclarable(filas) : null), [filas, esDecl]);
  const vistas = useMemo(() => filasDeLaPestana(filas, pestana)
    .filter((r) => !texto.trim() || tokenMatch(texto.trim(), r.proveedor, r.documento_completo, r.nit,
      Number(r.veces_en_el_libro || 1) > 1 ? 'repetido' : null)), [filas, pestana, texto]);
  const nombreSala = (id) => (sucursales || []).find((b) => String(b.id) === String(id))?.name ?? '';
  const exportar = async () => {
    try {
      const csv = esDecl ? csvDelDeclarable(filas, td, mes) : csvDelLibroCompleto(filas, t, nombreSala, mes);
      const compartido = await compartirCsv({ headers: csv.headers, rows: csv.rows, nombre: csv.archivo, modulo: esDecl ? 'libro_compras_declarable' : 'libro_compras_completo', detalle: { mes } });
      if (!compartido) return;
      if (esDecl) {
        useStaffStore.getState().appendAuditLog('LIBRO_COMPRAS_DECLARABLE_EXPORT', mes, {
          documentos: td.docs, credito_fiscal: td.credito,
          sin_contar: td.sinCuenta,
          documentos_repetidos: Math.round(td.repDocs),
          credito_repetido: td.repCredito,
        });
      } else {
        useStaffStore.getState().appendAuditLog('LIBRO_COMPRAS_COMPLETO_EXPORT', mes, {
          documentos: t.docs, credito_fiscal: t.credito,
          sin_registrar: t.sinCompra,
        });
      }
    } catch (e) { fallo('No se pudo armar el CSV', mensajeSiHay(e, '')); }
  };
  const grupos = todas && !esDecl ? [{ id: 'sala', titulo: 'Sucursal', activa: sala, porDefecto: 'ALL', onCambiar: setSala,
    opciones: [{ id: 'ALL', label: 'Todas' }, ...[...(sucursales || [])].sort((a, b) => ordenDeSala(a.id) - ordenDeSala(b.id)).map((b) => ({ id: String(b.id), label: b.name }))] }] : [];

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Libro de compras',
        headerSearchBarOptions: {
          placeholder: 'Proveedor, NIT o documento', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto(''),
        },
      }} />
      {grupos.length ? <MenuDeFiltros grupos={grupos} /> : null}
      <FijoArriba><Segmentos activa={pestana} onCambiar={setPestana} opciones={[{ id: 'todos', label: 'Todos' }, { id: 'sin_compra', label: 'Sin registrar' }, { id: 'declarable', label: 'Declarable' }]} /></FijoArriba>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 10, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {grupos.length ? <FiltrosActivos grupos={grupos} /> : null}
        <PasoDeMes mes={mes} onCambiar={setMes} />
        {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error} /></View> : null}
        {filas && !esDecl ? (
          <>
            <FilaDeKpis fallo={error && !filas?.length}>
              <Kpi icono="BookOpen" rotulo="Facturas" valor={String(t.docs)} color={MARCA.azul} apoyo={`${t.docs - t.sinCompra} registradas · ${t.sinCompra} sin registrar`} />
              <Kpi icono="SearchX" rotulo="Sin registrar" valor={String(t.sinCompra)} color={t.sinCompra ? MARCA.ambar : MARCA.verde} apoyo={`crédito ${m(t.creditoSinCompra)}`} onPress={t.sinCompra ? () => setPestana('sin_compra') : undefined} />
            </FilaDeKpis>
            {verMontos ? (
              <FilaDeKpis fallo={error && !filas?.length}>
                <Kpi icono="ShoppingCart" rotulo="Compras" valor={m(t.total)} color={MARCA.violeta} apoyo="del período" />
                <Kpi icono="Percent" rotulo="Crédito fiscal" valor={m(t.credito)} color={MARCA.verde} apoyo="del período" />
              </FilaDeKpis>
            ) : null}
            {t.sinCompra > 0 ? <View style={{ marginHorizontal: 16 }}><Aviso tono="cuidado" texto={`${t.sinCompra} factura(s) del proveedor todavía no están registradas como compra. Son ${m(t.creditoSinCompra)} de crédito fiscal que no entra al libro del Art. 86. La Ley de IVA da tres períodos para reclamarlo.`} /></View> : null}
          </>
        ) : null}
        {filas && td ? (
          <>
            <FilaDeKpis fallo={error && !filas?.length}>
              <Kpi icono="Percent" rotulo="Crédito declarable" valor={m(td.credito)} color={MARCA.verde} apoyo={`${td.docs - td.sinCuenta} cuentan · ${td.sinCuenta} no`} />
              <Kpi icono="Lock" rotulo="No cuentan" valor={String(td.sinCuenta)} color={td.sinCuenta ? MARCA.ambar : MARCA.verde} apoyo={td.trabado ? `trabado ${m(td.trabado)}` : 'nada trabado'} />
            </FilaDeKpis>
            {td.motivos.size ? (
              <View style={{ marginHorizontal: 16, gap: 4 }}>
                {[...td.motivos.entries()].sort((a, b) => b[1] - a[1]).map(([mot, k]) => <Text key={mot ?? 'x'} style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${k} · ${mot ?? 'Sin motivo'}`}</Text>)}
              </View>
            ) : null}
            {td.repRenglones ? <View style={{ marginHorizontal: 16 }}><Aviso tono="cuidado" texto={`${Math.round(td.repDocs)} documento(s) están registrados más de una vez (${td.repRenglones} filas). Hay ${m(td.repCredito)} de crédito fiscal contado de más.`} /></View> : null}
          </>
        ) : null}
        {filas && filas.length && puedeDescargar ? <View style={{ marginHorizontal: 16 }}><BotonGrande texto={esDecl ? 'Exportar el declarable (CSV)' : 'Exportar el libro (CSV)'} borde color={MARCA.azulClaro} onPress={exportar} /></View> : null}
        {filas == null ? <Cargando /> : vistas.length ? vistas.slice(0, paginas * PAGINA).map((r, i) => {
          const abre = !!r.json_path && r.dte_id;
          const repetido = Number(r.veces_en_el_libro || 1) > 1;
          return (
            <Pressable key={`${r.dte_id ?? ''}-${r.documento_completo}-${i}`} disabled={!abre}
              onPress={() => {
                Haptics.selectionAsync().catch(() => {});
                useStaffStore.getState().appendAuditLog('LIBRO_COMPRAS_VER_DOCUMENTO', String(r.dte_id ?? ''), { documento: r.documento_completo, tipo: r.documento_tipo });
                router.push({ pathname: '/factura-compra/[id]', params: { id: String(r.dte_id), fecha: r.fecha } });
              }}
              style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed && abre ? 0.98 : 1 }] })}>
              <Vidrio radio={16} interactivo={!!abre} tinte={repetido ? 'rgba(240,68,56,0.10)' : esDecl && !r.computa_credito ? 'rgba(247,144,9,0.08)' : undefined}>
                <View style={{ padding: 12, gap: 4 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{r.proveedor || 'Sin proveedor'}</Text>
                    <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{m(r.total)}</Text>
                  </View>
                  <Text selectable style={{ color: colorSistema.texto2, fontSize: 13 }}>
                    {[r.fecha ? fechaTexto(r.fecha, { day: 'numeric', month: 'short' }) : null, r.documento_tipo, r.documento_completo, r.nrc ? `NRC ${r.nrc}` : 'sin NRC', !esDecl && todas ? nombreSala(r.branch_id) : null].filter(Boolean).join(' · ')}
                  </Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`gravadas ${m(r.compras_gravadas)} · crédito ${m(r.credito_fiscal)}`}</Text>
                  <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                    {!esDecl && r.origen !== 'registrada' ? <Pildora texto="Sin registrar" color={MARCA.ambar} /> : null}
                    {esDecl ? <Pildora texto={r.computa_credito ? 'Cuenta' : 'No cuenta'} color={r.computa_credito ? MARCA.verde : MARCA.ambar} /> : null}
                    {repetido ? <Pildora texto={`Repetido ×${r.veces_en_el_libro}`} color={MARCA.rojo} /> : null}
                    {r.anulada ? <Pildora texto="Anulada" color={colorSistema.texto2} /> : null}
                  </View>
                  {esDecl && !r.computa_credito && r.motivo ? <Text style={{ color: MARCA.ambar, fontSize: 13 }}>{r.motivo}</Text> : null}
                </View>
              </Vidrio>
            </Pressable>
          );
        }) : error ? null : <Vacio>Sin compras este mes</Vacio>}
        {vistas.length > paginas * PAGINA ? <View style={{ marginHorizontal: 16 }}><BotonGrande texto={`Ver más · quedan ${vistas.length - paginas * PAGINA}`} borde color={MARCA.azulClaro} onPress={() => setPaginas((p) => p + 1)} /></View> : null}
      </ScrollView>
    </>
  );
}
