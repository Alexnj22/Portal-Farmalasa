// «Revisar» del inventario inicial: lo que espera señal, lo que falta para
// cerrar y todo lo contado, con búsqueda. Tocar lo que falta lo arregla ahí
// mismo: por identificar → elegir el producto (quien puede ligar); sin lote o sin
// vencimiento → contarlo de nuevo con el dato. Quitar sólo lo propio (o quien
// dirige); la base decide igual.
import { useEffect, useMemo, useState } from 'react';
import { Alert, Modal, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import { marcarProductosCreados } from '@nucleo/data/inventarioInicialCola';
import { srsNoAparece } from '@nucleo/data/inventarioInicialSrs';
import { anularEnInventarioInicial, compararCostosDeInventarioInicial, ponerSrsDeInventarioInicial, presentacionesParaInventarioInicial, resolverEnInventarioInicial } from '@nucleo/data/inventarioInicial';
import { sacarDeLaCola } from '@nucleo/data/inventarioInicialCola';
import {
  MARCAS_DE_REVISAR, SIN_FILTROS, TEXTO_DE_FALTANTE, faltanteDeLinea, lineaVencida, nombreDeDescripcion, porProducto, revisarContado, srsDeLinea, textoDeSrsGuardado, venceEnCaja,
} from '@nucleo/utils/inventarioInicial';
import { repetidosPorRevisar } from '@nucleo/utils/conteoEnVivo';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { useStaffStore } from '@nucleo/store/staffStore';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaHora12, hora12 } from '@nucleo/utils/hora';
import { hoySV } from '@nucleo/utils/fecha';
import Avatar from '../Avatar';
import ConAurora from './piel/ConAurora';
import EncabezadoDeHoja from './piel/EncabezadoDeHoja';
import { CampoDeEleccion, ElegirDeLista } from './piel/carga';
import Repetidos from '../conteos/Repetidos';
import Ficha from './Ficha';
import { colorSistema } from './piel/Formulario';
import { Aviso, BotonGrande, Campo, Opciones, Seccion, Vacio } from './piel/Piezas';
import BuscadorConFoto from './BuscadorConFoto';
import FotoDeProducto from './FotoDeProducto';
import ProductoNuevo from '../producto/ProductoNuevo';
import { MARCA } from './piel/marca';
import { fallo, listo, trabajando } from '../Progreso';

const esDeHoy = (v) => new Date(v).toDateString() === new Date().toDateString();
const cuanto = (l) => [formatQty(l.cantidad), String(l.presentacion ?? '').toLowerCase()].filter(Boolean).join(' ');
const resto = (l) => [
  l.lote ? `lote ${l.lote}` : null,
  l.vence ? `vence ${venceEnCaja(l.vence)}` : null,
  Number(l.vineta) > 0 ? `viñeta ${formatMoney(l.vineta)}` : null,
  textoDeSrsGuardado(srsDeLinea(l)) || null,
].filter(Boolean).join(' · ');
const detalle = (l) => [cuanto(l), resto(l)].filter(Boolean).join(' · ');

// La cantidad va a la derecha y el aviso va primero en su línea: el nombre usa todo el ancho.
function Linea({ foto, cantidad, unidad, quien, hora, titulo, sub, pildora, color, onPress, onQuitar, primero }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} onLongPress={onQuitar} accessibilityRole={onPress ? 'button' : undefined}
      accessibilityHint={onQuitar ? 'Mantén presionado para quitarlo' : undefined}
      style={({ pressed }) => ({ minHeight: 52, paddingVertical: 8, gap: 3, borderTopWidth: primero ? 0 : 0.5, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        {foto !== undefined ? <FotoDeProducto uri={foto} /> : null}
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }} numberOfLines={2}>{titulo}</Text>
          {sub || pildora ? (
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>
              {pildora ? <Text style={{ color, fontWeight: '700' }}>{pildora}{sub ? ' · ' : ''}</Text> : null}{sub}
            </Text>
          ) : null}
          {quien ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Avatar empleado={quien} tamano={20} pendientes={false} />
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${shortEmployeeName(quien.name)} · ${hora}`}</Text>
            </View>
          ) : null}
        </View>
        {cantidad != null ? (
          <View style={{ alignItems: 'flex-end', maxWidth: 84 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatQty(cantidad)}</Text>
            {unidad ? <Text numberOfLines={1} style={{ color: colorSistema.texto2, fontSize: 12 }}>{String(unidad).toLowerCase()}</Text> : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

// Elegir (o crear) de qué producto es lo contado por identificar, y por cuál presentación.
function Ligar({ inventarioId, linea, permisos, onCerrar, onLigado }) {
  const [crear, setCrear] = useState(null);   // lo que va puesto
  const [srs, setSrs] = useState(null);       // lo elegido en la SRS al crearlo
  const [producto, setProducto] = useState(null);
  const [pres, setPres] = useState(null);
  const elegir = async (p) => {
    setProducto(p); setPres(null);
    const r = await presentacionesParaInventarioInicial(p.id);
    setPres(r.presentaciones);
  };
  const ligar = async (valor) => {
    const p = pres.find((x) => x.value === valor);
    trabajando('Ligando…');
    const r = await resolverEnInventarioInicial(inventarioId, {
      codigo: linea.codigo || null, lineaId: linea.codigo ? null : linea.id, productId: producto.id, presentacion: p.label, factor: p.factor,
    });
    if (r.error) { fallo('No se pudo ligar', r.error); return; }
    const nuevo = srs ?? (linea.srs_resultado ? null : srsNoAparece(nombreDeDescripcion(linea.descripcion)));
    if (nuevo && permisos.guarda_srs) {
      const x = await ponerSrsDeInventarioInicial(linea.id, nuevo);
      if (x.error) Alert.alert('Se ligó el producto', x.error);
    }
    listo('Listo', `${r.cuantas} ${r.cuantas === 1 ? 'producto ligado' : 'productos ligados'} a ${producto.nombre}`);
    onLigado();
  };
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="¿De qué producto es?" subtitulo={[linea.descripcion, linea.codigo].filter(Boolean).join(' · ')} onCerrar={onCerrar} />
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
          {!producto ? (
            <BuscadorConFoto onElegir={elegir} inicial={nombreDeDescripcion(linea.descripcion)}
              onSrs={permisos.puede_crear_producto ? (r) => setCrear({ nombre: r.nombre.toUpperCase(), srs: r }) : null}
              pie={(t) => (permisos.puede_crear_producto ? (
                <View style={{ paddingTop: 10 }}><BotonGrande texto="Crear producto" borde onPress={() => setCrear({ nombre: /[A-Za-z]/.test(t) ? t.toUpperCase() : '' })} /></View>
              ) : null)} />
          ) : (
            <Seccion titulo={`${producto.nombre} · se contó por`}>
              {pres == null ? <Text style={{ color: colorSistema.texto2 }}>Cargando…</Text>
                : pres.length ? <Opciones opciones={pres.map((p) => ({ id: p.value, label: p.label, detalle: `${p.factor} ${p.factor === 1 ? 'unidad' : 'unidades'}` }))} valor={null} onCambiar={ligar} />
                  : <Aviso tono="cuidado" texto="Este producto no tiene presentaciones activas." />}
            </Seccion>
          )}
          {producto ? <Text onPress={() => setProducto(null)} style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600' }}>Elegir otro producto</Text> : null}
        </ScrollView>
      </ConAurora>
      {crear ? (
        <ProductoNuevo inicial={{ barcode: linea.codigo || '', ...crear }} onCerrar={() => setCrear(null)}
          onCreado={(ficha, x) => { setCrear(null); setSrs(x?.srs ?? null); marcarProductosCreados(inventarioId, ficha.id); elegir({ id: ficha.id, nombre: ficha.nombre }); }} />
      ) : null}
    </Modal>
  );
}

/** Lo contado, con quién lo contó: tocar corrige (o elige el producto) y mantener presionado quita. */
export function ListaContada({ titulo, inventarioId, lineas, permisos, userId, abierto, onRecontar, onRecargar }) {
  const personas = useStaffStore((s) => s.employees) ?? [];
  const [ligando, setLigando] = useState(null);
  const quitar = (l) => {
    if (!abierto || !(l.contado_por === userId || permisos.puede_resolver)) return undefined;
    return () => Alert.alert('¿Quitar lo contado?', `${l.products?.nombre ?? l.descripcion ?? 'Este producto'}: ${detalle(l)}`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Quitar', style: 'destructive', onPress: async () => {
        const r = await anularEnInventarioInicial(l.id);
        if (r.error) fallo('No se pudo quitar', r.error); else { listo('Quitado', l.products?.nombre ?? ''); onRecargar(); }
      } },
    ]);
  };
  const arreglar = (l) => {
    const f = faltanteDeLinea(l);
    if (!abierto) return undefined;
    if (f === 'sin_producto' && permisos.puede_resolver) return () => setLigando(l);
    // Tocarlo lo abre para corregirlo: quien lo contó o quien dirige.
    return l.contado_por === userId || permisos.puede_resolver ? () => onRecontar(l) : undefined;
  };

  return (
    <>
      <Seccion titulo={titulo} pie={abierto ? 'Toca un producto para corregirlo. Mantén presionado para quitarlo.' : undefined}>
        {lineas.map((l, i) => {
          const f = faltanteDeLinea(l);
          return (
            <Linea key={l.id} foto={l.products?.foto_url ?? null} quien={personas.find((e) => e.id === l.contado_por)} hora={esDeHoy(l.created_at) ? hora12(l.created_at) : fechaHora12(l.created_at)} primero={!i} titulo={l.products?.nombre ?? l.descripcion ?? 'Producto por identificar'}
              cantidad={l.cantidad} unidad={l.presentacion}
              sub={[resto(l), !l.product_id && l.codigo ? `código ${l.codigo}` : null].filter(Boolean).join(' · ')}
              pildora={f ? TEXTO_DE_FALTANTE[f] : lineaVencida(l, hoySV()) ? 'Vencido' : null} color={f ? MARCA.ambar : MARCA.rojo} onPress={arreglar(l)} onQuitar={quitar(l)} />
          );
        })}
      </Seccion>
      {ligando ? <Ligar inventarioId={inventarioId} linea={ligando} permisos={permisos} onCerrar={() => setLigando(null)} onLigado={() => { setLigando(null); onRecargar(); }} /> : null}
    </>
  );
}

const POR_TANDA = 50;

/** «Revisar»: todo lo contado, con búsqueda y filtros que se combinan. Cada uno con su cuenta. */
export default function LoContado({ inventarioId, lineas, nuevos, cola, permisos, userId, abierto, onRecontar, onRecargar }) {
  const personas = useStaffStore((s) => s.employees) ?? [];
  const [filtros, setFiltros] = useState(SIN_FILTROS);
  const [texto, setTexto] = useState('');
  const [cuantas, setCuantas] = useState(POR_TANDA);
  const [eligiendo, setEligiendo] = useState(null);   // 'laboratorio' | 'quien'
  const buscadas = useMemo(() => {
    const q = texto.trim();
    return q ? lineas.filter((l) => tokenMatch(q, l.products?.nombre ?? '', l.descripcion ?? '', l.codigo ?? '', l.lote ?? '', l.srs_registro ?? '')) : lineas;
  }, [lineas, texto]);
  const ver = useMemo(() => revisarContado(buscadas, filtros, { hoy: hoySV(), nuevos }), [buscadas, filtros, nuevos]);
  const cambiar = (c) => { setFiltros((x) => ({ ...x, ...c })); setCuantas(POR_TANDA); };
  const alternar = (k) => cambiar({ marcas: filtros.marcas.includes(k) ? filtros.marcas.filter((m) => m !== k) : [...filtros.marcas, k] });
  const nombre = (id) => { const e = personas.find((x) => x.id === id); return e ? shortEmployeeName(e.name) : 'Sin nombre'; };
  const filtra = !!texto.trim() || !!filtros.laboratorio || !!filtros.quien || filtros.marcas.length > 0;
  // Primero lo que frena el cierre.
  const filas = useMemo(() => [...ver.filas.filter(faltanteDeLinea), ...ver.filas.filter((l) => !faltanteDeLinea(l))], [ver]);
  const soloNuevos = filtros.marcas.includes('nuevo');
  const repetidos = useMemo(() => (abierto ? repetidosPorRevisar(lineas) : []), [lineas, abierto]);
  const listas = {
    laboratorio: { titulo: 'Laboratorio', opciones: ver.laboratorios.map(([l, n]) => ({ id: l, label: l, detalle: `${formatQty(n)} contados` })) },
    quien: { titulo: 'Quién contó', opciones: ver.personas.map(([id, n]) => ({ id, label: nombre(id), detalle: `${formatQty(n)} contados` })) },
  };

  return (
    <View style={{ gap: 14 }}>
      {cola.length ? (
        <Seccion titulo={`En el teléfono · ${cola.length} por enviar`} pie="Salen solos cuando hay señal.">
          {cola.map((c, i) => (
            <Linea key={c.clave} primero={!i} titulo={c.nombre || c.descripcion || 'Producto por identificar'} sub={[detalle(c), c.error].filter(Boolean).join('. ')}
              pildora={c.error ? 'No se guardó' : 'Por enviar'} color={c.error ? MARCA.rojo : MARCA.ambar}
              onQuitar={c.error ? () => sacarDeLaCola(c.clave) : undefined} />
          ))}
        </Seccion>
      ) : null}
      {filtra ? null : <Repetidos tipo="i" id={inventarioId} repetidos={repetidos} puede={!!permisos.puede_resolver} onCambio={onRecargar} />}
      {lineas.length ? (
        <View style={{ gap: 10 }}>
          <Campo multiline={false} value={texto} onChangeText={(v) => { setTexto(v); setCuantas(POR_TANDA); }} placeholder="Buscar producto, código o lote" clearButtonMode="while-editing" autoCorrect={false} />
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ flex: 1 }}><CampoDeEleccion texto={filtros.laboratorio || undefined} vacio="Laboratorio" onPress={() => setEligiendo('laboratorio')} /></View>
            <View style={{ flex: 1 }}><CampoDeEleccion texto={filtros.quien ? nombre(filtros.quien) : undefined} vacio="Quién contó" onPress={() => setEligiendo('quien')} /></View>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {filtra ? <Ficha texto="Limpiar" onPress={() => { cambiar(SIN_FILTROS); setTexto(''); }} /> : null}
            {MARCAS_DE_REVISAR.filter(({ k }) => ver.cuentas[k] > 0 || filtros.marcas.includes(k)).map(({ k, t }) => (
              <Ficha key={k} texto={`${t} (${formatQty(ver.cuentas[k])})`} activa={filtros.marcas.includes(k)} onPress={() => alternar(k)} />
            ))}
          </ScrollView>
        </View>
      ) : null}
      {!filas.length ? <Vacio titulo={filtra ? 'Sin coincidencias' : 'Sin productos contados'} detalle={filtra ? 'Prueba con otra búsqueda o quita un filtro.' : undefined} />
        : soloNuevos ? <ProductosNuevos inventarioId={inventarioId} filas={filas} porIdentificar={lineas.filter((l) => !l.product_id).length} veCostos={permisos.puede_ver_costos} />
          : <ListaContada titulo={`${formatQty(filas.length)} contados`} inventarioId={inventarioId} lineas={filas.slice(0, cuantas)} permisos={permisos} userId={userId} abierto={abierto} onRecontar={onRecontar} onRecargar={onRecargar} />}
      {!soloNuevos && filas.length > cuantas ? <BotonGrande texto={`Ver más (faltan ${formatQty(filas.length - cuantas)})`} borde onPress={() => setCuantas((n) => n + POR_TANDA)} /> : null}
      <ElegirDeLista visible={!!eligiendo} titulo={listas[eligiendo]?.titulo ?? ''} valor={filtros[eligiendo] || ''}
        opciones={[{ id: '', label: 'Todos' }, ...(listas[eligiendo]?.opciones ?? [])]}
        onElegir={(v) => cambiar({ [eligiendo]: v || '' })} onCerrar={() => setEligiendo(null)} />
    </View>
  );
}

// Los creados desde este conteo, uno por producto: para saber qué hay que conseguir.
function ProductosNuevos({ inventarioId, filas, porIdentificar, veCostos }) {
  const [costos, setCostos] = useState(new Map());
  useEffect(() => {
    if (!veCostos) return undefined;
    let vivo = true;
    compararCostosDeInventarioInicial(inventarioId).then((r) => { if (vivo && !r.error) setCostos(new Map(r.filas.map((f) => [f.product_id, Number(f.costo_ellos) || null]))); });
    return () => { vivo = false; };
  }, [inventarioId, veCostos]);
  return (
    <Seccion titulo="Productos nuevos" pie={porIdentificar ? `Quedan ${formatQty(porIdentificar)} por identificar: alguno puede ser nuevo también.` : undefined}>
      {porProducto(filas).map((p, i) => (
        <Linea key={p.id} foto={p.foto} primero={!i} titulo={p.nombre}
          cantidad={p.unidades} unidad={p.unidades === 1 ? 'unidad' : 'unidades'}
          sub={[p.laboratorio, textoDeSrsGuardado(p.srs), costos.get(p.id) ? `su costo ${formatMoney(costos.get(p.id))}` : null].filter(Boolean).join(' · ')} />
      ))}
    </Seccion>
  );
}
