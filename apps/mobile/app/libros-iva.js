// Libros de IVA, NATIVO — `LibrosIvaView` en resumen: para el mes (y la
// sucursal, a quien ve todas), cada libro con sus documentos, gravadas, el
// impuesto y el total —consumidor, contribuyentes, compras, anulados,
// percepción, retención, retención de renta y notas de crédito— y el aviso de
// ventas que se quedaron fuera del libro por no tener sello válido.
//
// Los totales salen del núcleo (`librosIva`), los mismos del portal y del ZIP.
// Tocar un libro abre su detalle renglón por renglón con sus avisos de
// cumplimiento y «Exportar CSV» (`componentes/fiscal/DetalleDeLibro`). Los
// permisos son los del portal: cada libro con su `libros_iva_tab_*`, las
// tarjetas de dinero con `libros_iva_ver_montos` y el CSV con
// `libros_iva_descargar`, que también abre el paquete del mes: el mismo ZIP de
// todas las salas que baja el portal (`paqueteDeLibrosIva`, núcleo),
// comprimido con `fflate` y compartido por la hoja del sistema.
//
// Como el portal (2026-10-19): a los cuatro cargos del área administrativa —y
// sólo a ellos, el contador no la ve— el resumen de los consumidores finales
// de después de las 6:00 p. m., que no se envían a Hacienda
// (`componentes/fiscal/CofNocheSinEnvio`), con su CSV.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import DetalleDeLibro from '../componentes/fiscal/DetalleDeLibro';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import {
  fetchAnexoRetencionRenta, fetchLibroAnulados, fetchLibroCompras, fetchLibroConsumidor, fetchLibroContribuyente,
  fetchLibroPercepcion, fetchLibroRetencion, fetchNotasCreditoCompras, fetchRetencionVentas, fetchVentasFueraDelLibro,
  fetchCofSinEnvioMh,
} from '@nucleo/data/librosIva';
import CofNocheSinEnvio from '../componentes/fiscal/CofNocheSinEnvio';
import { calcularTotales } from '@nucleo/utils/librosIva';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { mesSV, rangoDelMes } from '@nucleo/utils/fecha';
import { ordenDeSala } from '@nucleo/constants/erp';
import { FiltrosActivos, MenuDeFiltros } from '../componentes/Filtros';
import PasoDeMes from '../componentes/PasoDeMes';
import { compartirZip } from '../componentes/fiscal/zip';
import { BotonGrande, Cargando } from '../componentes/formulario/Piezas';
import { fallo, trabajando, cerrarProgreso } from '../componentes/Progreso';
import { paqueteDeLibrosIva } from '@nucleo/data/paqueteLibrosIva';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, Dato } from '../componentes/formulario/Piezas';
import Kpi, { FilaDeKpis } from '../componentes/inicio/Kpi';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
// Cada libro: qué se llama el impuesto en él y si es de ventas o de compras.
// `tab` es la pestaña del portal que da el permiso (`libros_iva_tab_<tab>`).
const LIBROS = [
  { k: 'consumidor', tab: 'consumidor', t: 'Ventas a consumidor', imp: 'Débito fiscal', docs: 'días' },
  { k: 'contribuyente', tab: 'contribuyente', t: 'Ventas a contribuyentes', imp: 'Débito fiscal', docs: 'créditos fiscales' },
  { k: 'compras', tab: 'compras', t: 'Compras', imp: 'Crédito fiscal', docs: 'documentos' },
  { k: 'anulados', tab: 'anulados', t: 'Anulados', imp: null, docs: 'anuladas' },
  { k: 'percepcion', tab: 'percepcion', t: 'Percepción', imp: 'Percepción', docs: 'documentos', base: 'Sujeto' },
  { k: 'retencion', tab: 'retencion', t: 'Retención', imp: 'Retención', docs: 'documentos', base: 'Sujeto' },
  { k: 'retencionVentas', tab: 'retencion', t: 'Retención que nos hicieron', imp: 'Retenido', docs: 'ventas', base: 'Sujeto' },
  { k: 'renta', tab: 'renta', t: 'Retención de renta', imp: 'Retención 10%', docs: 'documentos', base: 'Base' },
  { k: 'notas', tab: 'notas', t: 'Notas de crédito y débito', imp: 'IVA neto', docs: 'notas', base: 'Monto neto' },
];

export default function LibrosIva() {
  const { user, getScope, hasPermission } = useAuth();
  const verMontos = hasPermission('libros_iva_ver_montos');
  const puedeExportar = hasPermission('libros_iva_descargar');
  const libros = LIBROS.filter((l) => hasPermission(`libros_iva_tab_${l.tab}`));
  // El candado de verdad está en `get_cof_sin_envio_mh`; acá sólo se evita
  // pedirla y pintar un error.
  // El mismo permiso que el Corte Z: «Ver el cotejo completo» (2026-11-06).
  const esAdmin = hasPermission('corte_z_ver_envio_mh');
  const verCofNoche = esAdmin && hasPermission('libros_iva_tab_consumidor');
  const [abierto, setAbierto] = useState(null);
  const sucursales = useStaffStore((s) => s.branches);
  const todas = getScope?.('libros_iva') === 'ALL';
  const [mes, setMes] = useState(mesSV);
  const [zipeando, setZipeando] = useState(false);
  // El paquete del mes: los libros de TODAS las salas que el usuario alcanza,
  // una carpeta por libro y un CSV por sala (lo decide el núcleo).
  const paquete = async () => {
    setZipeando(true);
    trabajando('Armando el paquete…');
    try {
      const [desde, hasta] = rangoDelMes(mes);
      const nombreSucursal = (id) => (sucursales || []).find((b) => b.id === id)?.name || `Suc. ${id}`;
      const p = await paqueteDeLibrosIva({ desde, hasta, mes, nombreSucursal });
      cerrarProgreso();
      if (!p) { fallo('Paquete del mes', 'No hay libros con datos en este período.'); return; }
      await compartirZip({ entradas: p.entradas, nombre: p.nombre, modulo: 'libros_iva', detalle: { mes, paquete: 'mes-completo' } });
    } catch (e) {
      fallo('No se pudo armar el paquete', mensajeAmigable(e, 'Intenta de nuevo.'));
    } finally { setZipeando(false); }
  };
  const [salaElegida, setSala] = useState('ALL');
  const sala = todas ? (salaElegida === 'ALL' ? null : salaElegida) : String(user?.branchId ?? '');
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);
  const [recargando, setRecargando] = useState(false);

  const cargar = useCallback(async () => {
    const [desde, hasta] = rangoDelMes(mes);
    // Aparte: es un resumen de admin, y si falla no es un libro que falta.
    const cofNoche = verCofNoche ? Promise.resolve(fetchCofSinEnvioMh(desde, hasta, sala)).catch(() => ({ data: null })) : null;
    const r = await Promise.all([
      fetchLibroConsumidor(desde, hasta, sala), fetchLibroContribuyente(desde, hasta, sala), fetchLibroAnulados(desde, hasta, sala),
      fetchLibroCompras(desde, hasta, sala), fetchLibroPercepcion(desde, hasta, sala), fetchLibroRetencion(desde, hasta, sala),
      fetchNotasCreditoCompras(desde, hasta), fetchAnexoRetencionRenta(desde, hasta), fetchVentasFueraDelLibro(desde, hasta, sala),
      fetchRetencionVentas(desde, hasta, sala),
    ]);
    const cn = cofNoche ? await cofNoche : null;
    const fallo = r.find((x) => x.error)?.error;
    setError(fallo ? mensajeAmigable(fallo) : null);
    const [c, k, a, co, pe, re, nc, rt, fu, rv] = r.map((x) => x.data || []);
    const cae = (...n) => n.some((i) => r[i].error);
    setDatos({ fallos: { consumidor: cae(0), contribuyente: cae(1), anulados: cae(2), compras: cae(3, 6), percepcion: cae(4), retencion: cae(5), notas: cae(6), renta: cae(7), retencionVentas: cae(9) }, libros: { consumidor: c, contribuyente: k, anulados: a, compras: co, percepcion: pe, retencion: re, notas: nc, renta: rt, retencionVentas: rv }, fuera: fu[0] ?? null, cofNoche: cn?.data ?? null });
  }, [mes, sala, verCofNoche]);
  useEffect(() => { setDatos(null); setAbierto(null); cargar(); }, [cargar]);
  const nombreSala = useCallback((id) => (sucursales || []).find((b) => String(b.id) === String(id))?.name ?? '', [sucursales]);
  const sufijo = `${mes}${sala ? `_${nombreSala(sala).replace(/\s+/g, '-')}` : ''}`;

  const t = useMemo(() => (datos ? calcularTotales(datos.libros) : null), [datos]);
  const debito = t ? t.consumidor.debito + t.contribuyente.debito : 0;
  const grupos = todas ? [{ id: 'sala', titulo: 'Sucursal', activa: salaElegida, porDefecto: 'ALL', onCambiar: setSala,
    opciones: [{ id: 'ALL', label: 'Todas' }, ...[...(sucursales || [])].sort((a, b) => ordenDeSala(a.id) - ordenDeSala(b.id)).map((b) => ({ id: String(b.id), label: b.name }))] }] : [];

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Libros de IVA', headerLargeTitle: true }} />
      {grupos.length ? <MenuDeFiltros grupos={grupos} /> : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 10, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {grupos.length ? <FiltrosActivos grupos={grupos} /> : null}
        <PasoDeMes mes={mes} onCambiar={setMes} />
        {puedeExportar ? (
          <View style={{ marginHorizontal: 16 }}>
            <BotonGrande texto={zipeando ? 'Armando…' : 'Paquete del mes (ZIP)'} borde deshabilitado={zipeando} onPress={paquete} />
          </View>
        ) : null}
        {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error} /></View> : null}
        {t == null ? <Cargando /> : (
          <>
            {verMontos ? (
              <FilaDeKpis fallo={datos.fallos.consumidor || datos.fallos.contribuyente || datos.fallos.compras}>
                <Kpi icono="TrendingUp" rotulo="Débito fiscal" valor={formatMoney(debito)} color={MARCA.ambar} apoyo="de las ventas" />
                <Kpi icono="TrendingDown" rotulo="Crédito fiscal" valor={formatMoney(t.compras.debito)} color={MARCA.verde} apoyo={`${t.compras.docs} compras`} />
              </FilaDeKpis>
            ) : null}
            {!libros.length ? <View style={{ marginHorizontal: 16 }}><Aviso tono="cuidado" texto="Tu cargo no tiene ningún libro asignado." /></View> : null}
            {(datos.fuera?.documentos ?? 0) > 0 ? (
              <View style={{ marginHorizontal: 16 }}>
                <Aviso tono="cuidado" texto={`${datos.fuera.documentos} ${datos.fuera.documentos === 1 ? 'venta' : 'ventas'} por ${formatMoney(datos.fuera.monto)} ${datos.fuera.documentos === 1 ? 'quedó' : 'quedaron'} fuera del libro: ${datos.fuera.sin_sello ?? 0} sin sello y ${datos.fuera.sello_invalido ?? 0} con sello inválido.`} />
              </View>
            ) : null}
            {libros.map((l) => {
              const x = t[l.k];
              if (!x) return null;
              const open = abierto === l.k;
              // Un libro que no se leyó no dice $0.00.
              const noCargo = datos.fallos[l.k];
              const monto = (v) => (noCargo ? '—' : formatMoney(v));
              return (
                <View key={l.k} style={{ gap: 10 }}>
                <Pressable disabled={noCargo} onPress={() => { Haptics.selectionAsync().catch(() => {}); setAbierto(open ? null : l.k); }}
                  style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
                  <Vidrio radio={20} interactivo tinte={open ? `${MARCA.azulClaro}24` : undefined}>
                    <View style={{ padding: 12, gap: 2 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}>
                        <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{l.t}</Text>
                        <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{noCargo ? 'No se pudo leer' : `${x.docs} ${l.k === 'consumidor' && !sala ? 'filas (día · sucursal)' : l.docs}  ${open ? '▴' : '›'}`}</Text>
                      </View>
                      {x.exentas ? <Dato rotulo="Exentas" valor={monto(x.exentas)} primero /> : null}
                      {l.k !== 'anulados' ? <Dato rotulo={l.base ?? 'Gravadas'} valor={monto(x.gravadas)} primero={!x.exentas} /> : null}
                      {l.imp ? <Dato rotulo={l.imp} valor={monto(x.debito)} /> : null}
                      {x.retencion ? <Dato rotulo="Retención del cliente" valor={monto(x.retencion)} /> : null}
                      {!l.base ? <Dato rotulo="Total" valor={monto(x.total)} fuerte primero={l.k === 'anulados'} /> : null}
                    </View>
                  </Vidrio>
                </Pressable>
                {open ? <DetalleDeLibro tab={l.k} titulo={l.t} libros={datos.libros} totales={t} mes={mes} sufijo={sufijo} nombreSala={nombreSala} puedeExportar={puedeExportar} /> : null}
                </View>
              );
            })}
            {verCofNoche ? (() => {
              const [desde, hasta] = rangoDelMes(mes);
              return <CofNocheSinEnvio resumen={datos.cofNoche} mes={mes} desde={desde} hasta={hasta} sala={sala} sufijo={sufijo} />;
            })() : null}
          </>
        )}
      </ScrollView>
    </>
  );
}
