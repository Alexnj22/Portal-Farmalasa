// Inventario inicial, NATIVO — la herramienta principal para contar el
// inventario completo de una sucursal (2026-12-15; el portal es
// `InventarioInicialView`). De pie y con una mano: escanear → la hoja del
// producto (presentación, lote, vence, cantidad) → guardar → la cámara otra
// vez lista. Si el código no está, «Crear producto» con la ficha completa
// (sólo quien puede) o contarlo con lo que dice la caja.
//
// Todo se guarda primero en el teléfono (`inventarioInicialCola`) y sale con
// su clave: sin señal no se pierde nada ni se cuenta dos veces. Qué puede
// hacer cada quien lo dice la base (`inventario_inicial_permisos`); la
// pantalla sólo esconde.
//
// Quien dirige también abre el inventario y arma el equipo desde aquí.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, Platform, ScrollView, Text, useColorScheme, View } from 'react-native';
import { Stack, router, useFocusEffect, useIsFocused } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { guardar, leer } from '@plataforma/almacen';
import { escuchar } from '@plataforma/eventos';
import {
  agregarCodigo,
} from '@nucleo/data/fichaProducto';
import {
  abrirInventarioInicial, agregarCodigoAlContar, aprobarInventarioInicial, buscarParaInventarioInicial, cerrarInventarioInicial, compararCostosDeInventarioInicial, conocidoPorCodigo, ligarProductoCreado, lineasDeInventarioInicial,
  listarInventariosIniciales, nuevosDeInventarioInicial, permisosDeInventarioInicial, ponerSucursalDeInventarioInicial, quitarCodigoAlContar, reabrirInventarioInicial, sucursalesDeInventarioInicial, totalesDeInventarioInicial, ultimasDeInventarioInicial,
} from '@nucleo/data/inventarioInicial';
import {
  EVENTO_COLA_INVENTARIO_INICIAL, colaDeInventarioInicial, enviarColaDeInventarioInicial, conMemoria, marcarProductosCreados } from '@nucleo/data/inventarioInicialCola';
import { srsNoAparece } from '@nucleo/data/inventarioInicialSrs';
import { avisoDeCodigoCortado, avisoDelCodigo, conCodigosYTotales, despuesDeAprobar, faltaEnSucursalInicial, porQueNoAprueba, resumenDeInventarioInicial, srsParaGuardar, textoDeCostoTotal, textoDeOpcionales, textoDeSrs, venceEnCaja } from '@nucleo/utils/inventarioInicial';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { useCargaDeInventarioInicial } from '@nucleo/hooks/useCargaDeInventarioInicial';
import FijoArriba from '../componentes/FijoArriba';
import Segmentos from '../componentes/inventarioInicial/piel/Segmentos';
import Refrescar from '../componentes/inventarioInicial/piel/Refrescar';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando, Seccion, Vacio } from '../componentes/inventarioInicial/piel/Piezas';
import { CampoDeEleccion, ElegirDeLista } from '../componentes/inventarioInicial/piel/carga';
import { Pildora } from '../componentes/inventarioInicial/piel/PiezasDeAviso';
import Kpi, { FilaDeKpis } from '../componentes/inventarioInicial/piel/Kpi';
import Subfiltro from '../componentes/inventarioInicial/piel/Subfiltro';
import Escaner from '../componentes/Escaner';
import { papel } from '../componentes/inventarioInicial/piel/papel';
import EnVivo from '../componentes/conteos/EnVivo';
import { repetidosPorRevisar } from '@nucleo/utils/conteoEnVivo';
import { useConteoEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import BuscadorConFoto from '../componentes/inventarioInicial/BuscadorConFoto';
import AntesDeCerrar from '../componentes/inventarioInicial/AntesDeCerrar';
import EquipoDeConteo from '../componentes/inventarioInicial/EquipoDeConteo';
import ProductoNuevo from '../componentes/producto/ProductoNuevo';
import HojaDeConteo from '../componentes/inventarioInicial/HojaDeConteo';
import LoContado, { ListaContada } from '../componentes/inventarioInicial/LoContado';
import { MARCA } from '../componentes/inventarioInicial/piel/marca';
import { fallo, listo, trabajando } from '../componentes/Progreso';
import SinCosto from '../componentes/inventarioInicial/SinCosto';

const ESTADO = { ABIERTO: ['Contando', () => MARCA.ambar], CERRADO: ['Cerrado', () => MARCA.azulClaro], APROBADO: ['Aprobado', () => MARCA.verde] };
// Entre cerrar una hoja y abrir la cámara: iOS no abre un modal mientras otro se está yendo.
const RESPIRO = 450;

function Costos({ inventarioId }) {
  const [filas, setFilas] = useState(null);
  const [vista, setVista] = useState('con');
  const [cuantos, setCuantos] = useState(50);
  useEffect(() => {
    let vivo = true;
    compararCostosDeInventarioInicial(inventarioId).then((r) => { if (vivo) setFilas(r.error ? [] : r.filas); });
    return () => { vivo = false; };
  }, [inventarioId]);
  const pct = (f) => (f.costo_ellos > 0 && f.costo_nuestro > 0 ? (f.costo_ellos - f.costo_nuestro) / f.costo_nuestro : null);
  const visibles = useMemo(() => (filas ?? [])
    .filter((f) => vista === 'todos' || f.costo_ellos > 0)
    .sort((a, b) => Math.abs(pct(b) ?? 0) - Math.abs(pct(a) ?? 0)), [filas, vista]);
  if (!filas) return <Cargando />;
  return (
    <View style={{ gap: 12 }}>
      <Subfiltro activa={vista} onCambiar={setVista} opciones={[{ id: 'con', label: 'Con su costo' }, { id: 'todos', label: 'Todos' }]} />
      {visibles.length ? (
        <Seccion pie="Por unidad. La diferencia es su costo contra el nuestro.">
          {visibles.slice(0, cuantos).map((f, i) => {
            const p = pct(f);
            return (
              <View key={f.product_id} style={{ gap: 3, paddingVertical: 8, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16, fontWeight: '600' }} numberOfLines={2}>{f.nombre}</Text>
                  {p != null ? <Text style={{ color: p < 0 ? MARCA.verde : MARCA.rojo, fontSize: 16, fontWeight: '700' }}>{`${p > 0 ? '+' : ''}${Math.round(p * 100)}%`}</Text> : null}
                </View>
                <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>
                  {[`${formatQty(f.unidades)} u.`, `su costo ${f.costo_ellos > 0 ? formatMoney(f.costo_ellos) : '—'}`,
                    `el nuestro ${f.costo_nuestro > 0 ? formatMoney(f.costo_nuestro) : '—'}`, f.precio_nuestro > 0 ? `precio ${formatMoney(f.precio_nuestro)}` : null].filter(Boolean).join(' · ')}
                </Text>
              </View>
            );
          })}
        </Seccion>
      ) : <Vacio titulo="Sin costos" detalle="Aquí se comparan los dos costos de cada producto." />}
      {visibles.length > cuantos ? <BotonGrande texto={`Ver más (faltan ${formatQty(visibles.length - cuantos)})`} borde onPress={() => setCuantos((n) => n + 50)} /> : null}
    </View>
  );
}

export default function InventarioInicial() {
  const { user } = useAuth();
  const auditar = useStaffStore((s) => s.appendAuditLog);
  const hojas = papel(useColorScheme() === 'dark');
  const fondo = Platform.OS === 'android' ? colorSistema.fondo : hojas.fondo;
  const [inventarios, setInventarios] = useState(null);
  // Al volver a abrir la app, el mismo inventario en que estaba.
  const claveDelUltimo = `inventario_inicial_ultimo:${user?.id}`;
  const [elegidoId, setElegidoId] = useState(() => Number(leer(claveDelUltimo)) || null);
  const [eligiendo, setEligiendo] = useState(false);
  const [permisos, setPermisos] = useState(null);
  const [recordados, setRecordados] = useState(false);   // son los guardados en el teléfono: se releen al volver la señal
  const [lineas, setLineas] = useState(null);     // todo, sólo en «Revisar»
  const [nuevos, setNuevos] = useState(() => new Set());   // productos creados desde este conteo
  const [ultimas, setUltimas] = useState(null);   // { mias, todas, resumen }: lo de «Contar»
  const [cola, setCola] = useState([]);
  const [seccion, setSeccion] = useState('contar');
  const [error, setError] = useState(null);
  const [recargando, setRecargando] = useState(false);
  const [escaneando, setEscaneando] = useState(false);
  const [hoja, setHoja] = useState(null);           // { producto, codigo, recontar }
  const [sinBuscar, setSinBuscar] = useState(false); // no se pudo buscar: no había señal
  const [desconocido, setDesconocido] = useState(null); // el código que no está
  const [varios, setVarios] = useState(null);       // un código de varios productos
  const [escrito, setEscrito] = useState('');         // lo que se está buscando a mano
  const [campo, setCampo] = useState({ n: 0, foco: false });
  const [creando, setCreando] = useState(null);      // { barcode, nombre }
  const [equipo, setEquipo] = useState(false);
  const [cerrando, setCerrando] = useState(false);
  const [nombreNuevo, setNombreNuevo] = useState('');
  const [sucursalNueva, setSucursalNueva] = useState(null);
  const [otro, setOtro] = useState(false);          // abriendo otro, con uno ya abierto
  const [sucursales, setSucursales] = useState(null);   // { de: id del inventario, lista, error }
  const [eligiendoSucursal, setEligiendoSucursal] = useState(false);
  const recientes = useRef([]);
  const [, setVuelta] = useState(0);
  const [releer, setReleer] = useState(0);

  const inventario = useMemo(() => {
    const l = inventarios ?? [];
    return l.find((i) => i.id === elegidoId) ?? l.find((i) => i.estado === 'ABIERTO') ?? l[0] ?? null;
  }, [inventarios, elegidoId]);
  const id = inventario?.id ?? null;
  useEffect(() => { if (id) guardar(claveDelUltimo, String(id)); }, [id, claveDelUltimo]);
  const guardaVineta = !!permisos?.guarda_vineta;
  const guardaSrs = !!permisos?.guarda_srs;
  const enRevisar = seccion === 'contado';
  const abierto = inventario?.estado === 'ABIERTO';
  const enfocada = useIsFocused();
  const vivo = useConteoEnVivo({ tipo: 'i', id, yo: user?.id, activo: abierto && enfocada && !!permisos && (permisos.puede_contar || permisos.puede_resolver) });
  const todasLasSucursales = useStaffStore((s) => s.branches);
  // Sólo quien dirige la elige, y sólo hasta que se aprueba.
  // `null`: la del que se está abriendo.
  const idDeSucursal = otro ? null : id;
  const eligeSucursal = !!permisos?.puede_cerrar && (otro || inventario?.estado !== 'APROBADO');
  const deEste = sucursales?.de === idDeSucursal ? sucursales : null;
  const sucursalesDeEste = deEste?.lista ?? null;

  const cargarLista = useCallback(async () => {
    const r = await conMemoria(`lista:${user?.id}`, 'inventarios', listarInventariosIniciales());
    setInventarios(r.inventarios ?? []);
    setError(r.error);
  }, [user?.id]);
  // El costo total, sólo para quien ve costos y si la base ya lo da.
  const veTotales = !!permisos?.puede_ver_costos && conCodigosYTotales(permisos);
  const [totales, setTotales] = useState(null);   // { de, costo, sinCosto }
  const leerTotales = useCallback(async () => {
    const r = await totalesDeInventarioInicial(id);
    if (r.totales) setTotales({ de: id, ...r.totales });
  }, [id]);
  const carga = useCargaDeInventarioInicial(inventario?.estado === 'APROBADO' && conCodigosYTotales(permisos) ? inventario.conteo_id : null);
  const costoTotal = veTotales && totales?.de === id ? totales : null;
  const cargarLineas = useCallback(async () => {
    if (!id) return;
    const guarda = { conVineta: guardaVineta, conSrs: guardaSrs };
    if (enRevisar) {
      if (veTotales) leerTotales();
      const [r, n] = await Promise.all([lineasDeInventarioInicial(id, guarda), marcarProductosCreados().then(() => nuevosDeInventarioInicial(id))]);
      const e = r.error ?? n.error;
      if (e) setError(e); else { setError(null); setNuevos(n.nuevos); setLineas(r.lineas); }
      return;
    }
    if (veTotales) leerTotales();
    const r = await ultimasDeInventarioInicial(id, user?.id, guarda);
    if (r.error) setError(r.error); else { setError(null); setUltimas(r); }
  }, [id, guardaVineta, guardaSrs, enRevisar, user?.id, veTotales, leerTotales]);
  useEffect(() => { cargarLista(); }, [cargarLista]);
  useEffect(() => {
    // Sin inventario todavía, los permisos dicen quién lo puede abrir.
    if (inventarios == null) return undefined;
    let vivo = true;
    setPermisos(null); setLineas(null); setUltimas(null); recientes.current = [];
    conMemoria(`permisos:${user?.id}:${id}`, 'permisos', permisosDeInventarioInicial(id)).then((r) => {
      if (!vivo) return;
      // Sin señal y sin nada recordado no se sabe qué puede hacer: se dice, no se adivina.
      if (r.error) { setError(r.error); if (r.deRed) return; }
      setPermisos(r.permisos);
      setRecordados(!!r.recordado);
    });
    return () => { vivo = false; };
  }, [id, inventarios == null, releer]); // eslint-disable-line react-hooks/exhaustive-deps
  const vueltaDeSucursales = useRef(0);
  const cargarSucursales = useCallback(async () => {
    const mia = ++vueltaDeSucursales.current;
    if (!eligeSucursal) return;
    const r = await sucursalesDeInventarioInicial(idDeSucursal);
    if (mia !== vueltaDeSucursales.current) return;
    // Si falla, la lista que ya se había leído se queda.
    setSucursales((x) => ({ de: idDeSucursal, lista: r.error ? (x?.de === idDeSucursal ? x.lista : null) : r.sucursales, error: r.error }));
  }, [idDeSucursal, eligeSucursal, enRevisar]);
  useEffect(() => { cargarSucursales(); }, [cargarSucursales, inventario?.branch_id]);
  // Lo contado, cuando ya se sabe qué guarda la base, y otra vez al volver la señal.
  useEffect(() => { if (permisos) cargarLineas(); }, [!permisos, recordados, cargarLineas]); // eslint-disable-line react-hooks/exhaustive-deps

  // La cola: se lee al cambiar, y se manda al volver a la app, al entrar y cada rato.
  const leerCola = useCallback(() => setCola(id ? colaDeInventarioInicial(id) : []), [id]);
  useEffect(() => { leerCola(); return escuchar(EVENTO_COLA_INVENTARIO_INICIAL, leerCola); }, [leerCola]);
  const enviar = useCallback(async (manual = false) => {
    const r = await enviarColaDeInventarioInicial();
    if (r.enviadas) cargarLineas();
    if (manual) {
      if (r.sinSenal && r.contesto) fallo('El portal no responde', 'Lo contado sigue en el teléfono y sale solo.');
      else if (r.sinSenal) fallo('Sin señal', 'Lo contado sigue en el teléfono. Sale solo cuando haya señal.');
      else if (r.enviadas) listo('Enviado', `${r.enviadas} ${r.enviadas === 1 ? 'producto' : 'productos'}`);
    }
  }, [cargarLineas]);
  // Los permisos recordados o de hace rato pueden haber cambiado: al volver se
  // leen otra vez, sin vaciar la pantalla. Sin señal se quedan los que hay.
  const inventarioDeAhora = useRef(id);
  useEffect(() => { inventarioDeAhora.current = id; }, [id]);
  const releerPermisos = useCallback(async () => {
    if (inventarios == null) return;
    const r = await conMemoria(`permisos:${user?.id}:${id}`, 'permisos', permisosDeInventarioInicial(id));
    if (!r.error && !r.recordado && inventarioDeAhora.current === id) { setPermisos(r.permisos); setRecordados(false); }
  }, [id, user?.id, inventarios == null]); // eslint-disable-line react-hooks/exhaustive-deps
  useFocusEffect(useCallback(() => { enviar(); }, [enviar]));
  useFocusEffect(useCallback(() => { releerPermisos(); }, [releerPermisos, inventario?.estado]));
  useEffect(() => {
    const s = AppState.addEventListener('change', (e) => { if (e === 'active') { enviar(); releerPermisos(); } });
    return () => s.remove();
  }, [enviar, releerPermisos]);
  useEffect(() => {
    if (!recordados) return undefined;
    const t = setInterval(() => releerPermisos(), 20000);
    return () => clearInterval(t);
  }, [recordados, releerPermisos]);
  useEffect(() => {
    if (!cola.some((c) => !c.error)) return undefined;
    const t = setInterval(() => enviar(), 20000);
    return () => clearInterval(t);
  }, [cola, enviar]);

  // En «Revisar» sale de la lista; en «Contar», de la base, sin bajarla.
  const resumen = useMemo(() => (enRevisar && lineas ? resumenDeInventarioInicial(lineas) : ultimas?.resumen ?? null), [enRevisar, lineas, ultimas]);

  // El código que no estaba queda en el producto, sin preguntar. La hoja dice qué
  // pasó y deja deshacerlo; el conteo no espera por esto.
  const [avisoCodigo, setAvisoCodigo] = useState(null);   // { productoId, tono, texto, deshacer }
  const ponerCodigo = async (p, codigo) => {
    setAvisoCodigo(null);
    const a = avisoDelCodigo(codigo, await agregarCodigoAlContar(id, p.id, codigo));
    setAvisoCodigo(a ? { productoId: p.id, ...a } : null);
  };
  const deshacerCodigo = async () => {
    const a = avisoCodigo;
    if (!a?.deshacer) return;
    setAvisoCodigo({ ...a, deshacer: null });   // un segundo toque no lo pide otra vez
    const r = await quitarCodigoAlContar(id, a.deshacer);
    setAvisoCodigo({ productoId: a.productoId, deshacer: r.quitado ? null : a.deshacer, tono: r.quitado ? 'nota' : 'cuidado', texto: r.quitado ? 'El código se quitó del producto.' : `El código no se quitó. ${r.error ?? ''}`.trim() });
  };
  // ── Escanear ─────────────────────────────────────────────────────────────
  const leido = async (codigo) => {
    const r = await buscarParaInventarioInicial(codigo);
    // Sin señal no se sabe de qué producto es, pero el código sí se puede contar.
    if (r.deRed) { setEscaneando(false); setTimeout(() => { setSinBuscar(true); setDesconocido(codigo); }, RESPIRO); return true; }
    setSinBuscar(false);
    if (r.error && !r.porCodigo.length) { fallo('No se pudo buscar', r.error); return false; }
    // No está en el catálogo, pero puede que ya se sepa de qué producto es.
    const sabido = !r.porCodigo.length && conCodigosYTotales(permisos) ? await conocidoPorCodigo(id, codigo) : null;
    setEscaneando(false);
    setTimeout(() => {
      if (sabido?.producto) { setHoja({ producto: sabido.producto, codigo }); ponerCodigo(sabido.producto, codigo); }
      else if (r.porCodigo.length === 1) setHoja({ producto: r.porCodigo[0], codigo });
      else if (r.porCodigo.length > 1) setVarios({ codigo, productos: r.porCodigo });
      else setDesconocido(codigo);
    }, RESPIRO);
    return true;
  };
  // Vaciar el campo donde se escribe el producto (y, con `foco`, dejarlo listo).
  const limpiarCampo = (foco = false) => { setEscrito(''); setCampo((c) => ({ n: c.n + 1, foco })); };
  // Un código que parece cortado: lo escaneado vuelve a la cámara; lo escrito, al campo vacío.
  const leerDeNuevo = () => { const deCamara = !!desconocido; setDesconocido(null); setSinBuscar(false); limpiarCampo(!deCamara); if (deCamara) setEscaneando(true); };
  const avisoCortado = (codigo) => {
    const texto = avisoDeCodigoCortado(codigo);
    return texto ? <View style={{ gap: 10 }}><Aviso tono="cuidado" texto={texto} /><BotonGrande texto="Leer otra vez" onPress={leerDeNuevo} /></View> : null;
  };
  const recontar = (l) => setHoja({ producto: l.product_id ? { id: l.product_id, ...l.products } : null, codigo: l.codigo, recontar: l });
  const guardado = ({ enEspera }) => {
    const h = hoja;
    recientes.current = [{ ...h, enEspera, en: Date.now() }, ...recientes.current].slice(0, 8);
    setHoja(null); setVuelta((v) => v + 1);
    if (!enEspera) { if (h?.producto?.id) vivo.conto(h.producto.id); cargarLineas(); }
    // Lo que se recuenta desde «Lo contado» vuelve ahí; lo escrito a mano, al
    // campo para escribir el siguiente; lo escaneado, a la cámara.
    if (h?.recontar) return;
    setTimeout(() => (h?.aMano ? limpiarCampo(true) : setEscaneando(true)), RESPIRO);
  };
  // Guardó y sigue con otro lote del mismo producto: la hoja no se cierra.
  const sigue = ({ enEspera }) => {
    recientes.current = [{ ...hoja, enEspera, en: Date.now() }, ...recientes.current].slice(0, 8);
    setVuelta((v) => v + 1);
    const p = hoja?.producto?.id;
    if (!enEspera) { if (p) { vivo.conto(p); vivo.abrir(p); } cargarLineas(); }
  };
  // Un producto sin presentación con qué contarlo: se cuenta con su código y se identifica después.
  const sinPresentacion = () => {
    const h = hoja;
    setHoja(null);
    setTimeout(() => setHoja({ producto: null, codigo: h.codigo || h.producto?.codigo_barras || null, aMano: h.aMano, descripcion: h.producto?.nombre ?? '' }), RESPIRO);
  };
  // Elegido por nombre con un código que no estaba: se cuenta con ese código y,
  // quien puede, lo agrega al producto.
  const elegidoPorNombre = (p) => {
    const codigo = desconocido;
    limpiarCampo(); setDesconocido(null);
    const hojaDe = { producto: p, codigo: codigo ?? p.codigo_barras, aMano: !codigo };
    if (codigo && conCodigosYTotales(permisos)) { setHoja(hojaDe); ponerCodigo(p, codigo); return; }
    if (!codigo || !permisos?.puede_crear_producto) { setHoja(hojaDe); return; }
    const contar = () => setTimeout(() => setHoja(hojaDe), RESPIRO);
    Alert.alert('¿Agregar el código?', `El código ${codigo} queda en ${p.nombre}: la próxima vez sale al escanear.`, [
      { text: 'No', style: 'cancel', onPress: contar },
      { text: 'Agregar', onPress: async () => {
        trabajando('Agregando el código…');
        const r = await agregarCodigo(p.id, codigo);
        if (r.error) fallo('No se agregó el código', r.error);
        else { listo('Código agregado', p.nombre); auditar('PRODUCTO_CODIGO_AGREGADO', String(p.id), { codigo, desde: 'app' }); }
        contar();
      } },
    ]);
  };

  const abrir = async () => {
    const nombre = nombreNuevo.trim();
    if (!nombre) return;
    trabajando('Abriendo…');
    const r = await abrirInventarioInicial(nombre, sucursalNueva);
    if (r.error) { fallo('No se pudo abrir', r.error); return; }
    listo('Inventario abierto', 'Agrega a quienes van a contar.');
    setNombreNuevo(''); setSucursalNueva(null); setOtro(false); setSeccion('contar'); setElegidoId(r.id);
    await cargarLista();
    setTimeout(() => setEquipo(true), RESPIRO);
  };
  const ponerSucursal = async (sucursalId) => {
    if (!idDeSucursal) { setSucursalNueva(sucursalId); return; }
    trabajando('Guardando la sucursal…');
    const r = await ponerSucursalDeInventarioInicial(id, sucursalId);
    if (r.error) { fallo('No se guardó la sucursal', r.error); return; }
    listo('Sucursal guardada', nombreDeSucursal(sucursalId) ?? '');
    cargarLista();
  };
  const nombreDeSucursal = (b) => (b == null ? null : (sucursalesDeEste?.find((x) => Number(x.id) === Number(b))?.nombre
    ?? todasLasSucursales?.find((x) => Number(x.id) === Number(b))?.name ?? null));
  const faltaSucursal = faltaEnSucursalInicial(inventario, sucursalesDeEste);
  // La hoja «Antes de cerrar» muestra lo que quedó sin costo o sin descuentos y confirma ahí mismo.
  const cerrar = async () => {
    setCerrando(false);
    trabajando('Cerrando…');
    const r = await cerrarInventarioInicial(id);
    if (r.error) { fallo('No se pudo cerrar', r.error); return; }
    if (!r.ok) { fallo('Falta arreglar', 'Arregla lo que falta para poder cerrar.'); setSeccion('contado'); cargarLineas(); return; }
    listo('Inventario cerrado', 'Ya no se puede contar.');
    cargarLista();
  };
  // Quién aprueba lo decide la base; aquí se dice por qué no.
  const conteYo = (lineas ?? []).some((l) => l.contado_por === user?.id);
  const noAprueba = porQueNoAprueba({ permisos, conteYo, cerreYo: !!user?.id && inventario?.cerrado_por === user.id });
  const aprobar = () => Alert.alert('¿Aprobar el inventario?', `Son ${formatQty(resumen.productos)} ${resumen.productos === 1 ? 'producto' : 'productos'} y ${formatQty(resumen.unidades)} unidades en ${nombreDeSucursal(inventario.branch_id) ?? inventario.nombre}.${costoTotal ? ` Costo total: ${textoDeCostoTotal(costoTotal)}.` : ''} No se puede deshacer. ${despuesDeAprobar(permisos).pregunta}`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Aprobar', onPress: async () => {
      trabajando('Aprobando…');
      const r = await aprobarInventarioInicial(id);
      if (r.error) {
        fallo('No se pudo aprobar', r.error);
        // Sin internet pudo quedar aprobado: se vuelve a leer, y repetirlo no duplica nada.
        cargarLista();
        return;
      }
      listo('Inventario aprobado', despuesDeAprobar(permisos).aviso);
      cargarLista();
    } },
  ]);
  const reabrir = async () => {
    trabajando('Abriendo…');
    const r = await reabrirInventarioInicial(id);
    if (r.error) { fallo('No se pudo abrir', r.error); return; }
    listo('Abierto de nuevo', 'Ya se puede contar.');
    cargarLista();
  };

  const secciones = [
    { id: 'contar', label: 'Contar' },
    { id: 'contado', label: 'Revisar' },
    ...(permisos?.puede_ver_costos ? [{ id: 'costos', label: 'Costos' }] : []),
  ];
  const [estado, colorEstado] = ESTADO[inventario?.estado] ?? ['', () => colorSistema.texto2];

  let cuerpo;
  if (inventarios == null) cuerpo = error ? <Aviso tono="freno" texto={error} /> : <Cargando />;
  else if (error && (!inventario || !permisos)) cuerpo = (
    <View style={{ gap: 12 }}>
      <Aviso tono="freno" texto={error} />
      <BotonGrande texto="Intentar de nuevo" borde onPress={() => { setError(null); setReleer((n) => n + 1); cargarLista(); }} />
    </View>
  );
  else if (!permisos) cuerpo = <Cargando />;
  else if (!inventario || otro) {
    cuerpo = permisos.puede_resolver ? (
      <Seccion titulo={otro ? 'Abrir otro inventario' : 'Abrir un inventario'} pie="Ponle un nombre que lo distinga. Después agregas a quienes van a contar.">
        <Campo multiline={false} value={nombreNuevo} onChangeText={setNombreNuevo} placeholder="Nombre del inventario" maxLength={80} />
        {deEste && !sucursalesDeEste?.length ? <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>La sucursal se pone después, en «Revisar».</Text> : null}
        {sucursalesDeEste?.length ? <CampoDeEleccion texto={nombreDeSucursal(sucursalNueva)} vacio="¿De qué sucursal es? (se puede poner después)" onPress={() => setEligiendoSucursal(true)} /> : null}
        <BotonGrande texto="Abrir" deshabilitado={!nombreNuevo.trim()} onPress={abrir} />
        {otro ? <BotonGrande texto="Cancelar" borde onPress={() => { setOtro(false); setNombreNuevo(''); setSucursalNueva(null); }} /> : null}
      </Seccion>
    ) : <Vacio titulo="Sin inventarios" detalle="Cuando te agreguen a uno, aparece aquí." />;
  }
  else if (!permisos.puede_contar && !permisos.puede_resolver) cuerpo = <Vacio titulo="Sin acceso a este conteo" detalle="Pídele a quien dirige el inventario que te agregue." />;
  else if (seccion === 'costos') cuerpo = <View style={{ gap: 14 }}>{veTotales ? <SinCosto key={id} inventarioId={id} onCambio={leerTotales} /> : null}<Costos inventarioId={id} /></View>;
  else if (seccion === 'contado') {
    cuerpo = (
      <View style={{ gap: 14 }}>
        {/* Arriba: con muchos productos quedaba al final de la lista. */}
        {eligeSucursal ? (
          <Seccion titulo="Sucursal" pie={deEste?.error && !sucursalesDeEste ? undefined : faltaSucursal ?? undefined}>
            {inventario.branch_id || sucursalesDeEste?.length
              ? <CampoDeEleccion texto={nombreDeSucursal(inventario.branch_id)} vacio="¿De qué sucursal es?" deshabilitado={!sucursalesDeEste?.length} onPress={() => setEligiendoSucursal(true)} />
              : <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{deEste ? 'Sin sucursal' : 'Buscando las sucursales…'}</Text>}
            {deEste?.error && !sucursalesDeEste ? (
              <>
                <Aviso tono="freno" texto={`No se pudieron leer las sucursales. ${deEste.error}`} />
                <BotonGrande texto="Intentar de nuevo" borde onPress={cargarSucursales} />
              </>
            ) : null}
          </Seccion>
        ) : null}
        {costoTotal ? <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600', marginLeft: 4 }}>{`Costo total: ${textoDeCostoTotal(costoTotal)}`}</Text> : null}
        {textoDeOpcionales(resumen?.opcionales) ? <Text style={{ color: colorSistema.texto2, fontSize: 14, marginLeft: 4 }}>{textoDeOpcionales(resumen.opcionales)}</Text> : null}
        {permisos.puede_cerrar && abierto && lineas ? (
          <BotonGrande texto={resumen?.pendientes ? `Falta arreglar ${resumen.pendientes} para cerrar` : 'Cerrar inventario'}
            deshabilitado={!!resumen?.pendientes || cola.length > 0} onPress={() => setCerrando(true)} borde />
        ) : null}
        {permisos.puede_cerrar && inventario.estado === 'CERRADO' && resumen?.lineas ? (noAprueba
          ? <Aviso texto={noAprueba} />
          : <BotonGrande texto="Aprobar inventario" deshabilitado={cola.length > 0 || !!resumen.pendientes || !!faltaSucursal} onPress={aprobar} />) : null}
        {inventario.estado === 'APROBADO' ? <Aviso tono={carga?.tono === 'cuidado' ? 'cuidado' : 'nota'} texto={carga?.texto ?? `Este inventario ya está aprobado. ${despuesDeAprobar(permisos).estado}`} /> : null}
        {carga?.tono === 'cuidado' ? <BotonGrande texto="Ver el conteo" borde onPress={() => router.push(`/conteo/${inventario.conteo_id}`)} /> : null}
        {permisos.puede_cerrar && inventario.estado === 'CERRADO' ? <BotonGrande texto="Abrir de nuevo" borde onPress={reabrir} /> : null}
        {lineas == null ? (error ? <Aviso tono="freno" texto={error} /> : <Cargando />) : (
          <LoContado inventarioId={id} lineas={lineas} nuevos={nuevos} cola={cola} permisos={permisos} userId={user?.id} abierto={abierto}
            onRecargar={cargarLineas}
            onRecontar={recontar} />
        )}
      </View>
    );
  } else {
    const ultimos = [
      ...cola.map((c) => ({ k: c.clave, nombre: c.nombre || c.descripcion || 'Producto por identificar', sub: [[c.cantidad, c.presentacion?.toLowerCase(), c.lote, c.vence ? venceEnCaja(c.vence) : null].filter(Boolean).join(' · '), c.error].filter(Boolean).join('. '), espera: !c.error, error: !!c.error })),
    ].slice(0, 8);
    // Se escribe aquí mismo (2026-12-16, usuario: «para escribir debe salir ahí
    // mismo»): el botón queda sólo para la cámara.
    const buscador = (
      <BuscadorConFoto key={`${campo.n}-${desconocido ?? ''}`} autoFocus={campo.foco} onTexto={setEscrito} onElegir={elegidoPorNombre} onSrs={(r) => {
        limpiarCampo();
        if (permisos.puede_crear_producto) { setCreando({ barcode: desconocido ?? '', nombre: r.nombre.toUpperCase(), srs: r }); return; }
        const codigo = desconocido; setDesconocido(null);
        setHoja({ producto: null, codigo, aMano: !codigo, descripcion: textoDeSrs(r), srs: srsParaGuardar(r) });
      }} pie={(t, { sinSenal }) => {
        const nombre = /[A-Za-zÁÉÍÓÚÑáéíóúñ]/.test(t) ? t.toUpperCase() : '';
        const codigo = desconocido || (nombre ? null : t);
        return (
          <View style={{ gap: 10, paddingTop: 14 }}>
            {desconocido ? null : avisoCortado(codigo)}
            <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{sinSenal ? 'Puedes contarlo ya y elegir el producto después.' : '¿No está en la lista?'}</Text>
            {sinSenal ? null : permisos.puede_crear_producto ? (
              <BotonGrande texto="Crear producto" onPress={() => { limpiarCampo(); setCreando({ barcode: codigo, nombre }); }} />
            ) : <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Para crearlo, pídeselo a un administrador o al jefe de compras.</Text>}
            <BotonGrande texto="Contar ahora e identificar después" borde
              onPress={() => { limpiarCampo(); setDesconocido(null); setHoja({ producto: null, codigo, aMano: !desconocido, descripcion: nombre, srs: sinSenal ? null : srsNoAparece(t) }); }} />
          </View>
        );
      }} />
    );
    // Mientras se escribe, la pantalla es de los resultados.
    const escribiendo = abierto && !sinBuscar && escrito.trim().length > 1;
    cuerpo = (
      <View style={{ gap: 14 }}>
        {cola.some((c) => !c.error) ? (
          <View style={{ gap: 6 }}>
            <Aviso tono="cuidado" texto={cola.filter((c) => !c.error).length === 1 ? '1 por enviar. Está guardado en el teléfono y sale solo cuando haya señal.' : `${cola.filter((c) => !c.error).length} por enviar. Están guardados en el teléfono y salen solos cuando haya señal.`} />
            <Text onPress={() => enviar(true)} style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600', marginLeft: 4 }}>Enviar ahora</Text>
          </View>
        ) : null}
        {!abierto ? <Aviso tono="cuidado" texto={`Este inventario está ${estado.toLowerCase()}: ya no se cuenta.`} /> : (<>
          {desconocido && sinBuscar ? (
            <Seccion titulo={`Sin señal para buscar ${desconocido}`}>
              {avisoCortado(desconocido)}
              <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Puedes contarlo ya: se guarda con su código y después se elige el producto.</Text>
              <BotonGrande texto="Contar ahora e identificar después" onPress={() => { const c = desconocido; setDesconocido(null); setHoja({ producto: null, codigo: c }); }} />
              <BotonGrande texto="Buscar de nuevo" borde onPress={() => { const c = desconocido; setDesconocido(null); leido(c); }} />
            </Seccion>
          ) : desconocido ? (
            <Seccion titulo={`El código ${desconocido} no está`}>
              {avisoCortado(desconocido)}
              <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Si es un producto que ya existe con otro código, búscalo por su nombre.</Text>
              {buscador}
              {escribiendo ? null : (<>
              {permisos.puede_crear_producto ? <BotonGrande texto="Crear producto" onPress={() => setCreando({ barcode: desconocido })} /> : (
                <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Para crearlo, pídeselo a un administrador o al jefe de compras.</Text>
              )}
              <BotonGrande texto="Contar ahora e identificar después" borde color={colorSistema.texto2}
                onPress={() => { const c = desconocido; setDesconocido(null); setHoja({ producto: null, codigo: c }); }} />
              <Text onPress={() => setDesconocido(null)} style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600', textAlign: 'center' }}>Olvidarlo</Text>
              </>)}
            </Seccion>
          ) : (
            <View style={{ gap: 10 }}>
              <BotonGrande texto="Escanear" onPress={() => setEscaneando(true)} />
              {buscador}
            </View>
          )}
        </>)}
        {escribiendo ? null : (<>
        {resumen ? (
          <View style={{ marginHorizontal: -16 }}><FilaDeKpis>
            <Kpi icono="Package" rotulo="Productos" valor={formatQty(resumen.productos)} color={MARCA.azulClaro} apoyo={`${formatQty(resumen.unidades)} unidades`} />
            <Kpi icono="AlertTriangle" rotulo="Por arreglar" valor={formatQty(resumen.pendientes)} color={resumen.pendientes ? MARCA.ambar : MARCA.verde}
              apoyo={resumen.pendientes ? 'En «Revisar»' : 'Todo completo'} />
          </FilaDeKpis></View>
        ) : null}
        {costoTotal ? <Text style={{ color: colorSistema.texto2, fontSize: 15, marginLeft: 4 }}>{`Costo total: ${textoDeCostoTotal(costoTotal)}`}</Text> : null}
        {ultimos.length ? (
          <Seccion titulo="En el teléfono">
            {ultimos.map((u, i) => (
              <View key={u.k} style={{ gap: 2, paddingVertical: 6, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '600' }} numberOfLines={1}>{u.nombre}</Text>
                  {u.espera ? <Pildora texto="Por enviar" color={MARCA.ambar} /> : u.error ? <Pildora texto="No se guardó" color={MARCA.rojo} /> : null}
                </View>
                <Text style={{ color: u.error ? MARCA.rojo : colorSistema.texto2, fontSize: 13 }}>{u.sub}</Text>
              </View>
            ))}
          </Seccion>
        ) : null}
        {ultimas?.mias.length ? (
          <ListaContada titulo="Lo último que contaste" inventarioId={id} lineas={ultimas.mias} permisos={permisos} userId={user?.id} abierto={abierto}
            onRecontar={recontar} onRecargar={cargarLineas} />
        ) : null}
        {ultimas?.todas.length ? (
          <ListaContada titulo="Lo último de todos" inventarioId={id} lineas={ultimas.todas} permisos={permisos} userId={user?.id} abierto={abierto}
            onRecontar={recontar} onRecargar={cargarLineas} />
        ) : null}
        {ultimas?.mias.length || ultimas?.todas.length ? <BotonGrande texto={resumen ? `Ver todo (${formatQty(resumen.lineas)})` : 'Ver todo'} borde onPress={() => setSeccion('contado')} /> : null}
        </>)}
      </View>
    );
  }

  return (
    <>
      {/* El fondo y la barra, los de la línea nueva: sólo en esta pantalla. El resto
          de la app los estrena en enero y entonces esto sobra. */}
      <Stack.Screen options={{ ...BARRA_FIJA, title: 'Inventario inicial', contentStyle: { backgroundColor: fondo },
        ...(Platform.OS === 'android' ? { headerStyle: { backgroundColor: fondo } } : { headerTintColor: hojas.marca, headerTitleStyle: { color: hojas.tinta } }) }} />
      {inventario && permisos && !otro ? (
        <FijoArriba><Segmentos activa={seccion} onCambiar={(s) => { setSeccion(s); }} opciones={secciones} /></FijoArriba>
      ) : null}
      <ScrollView contentInsetAdjustmentBehavior="automatic" automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 60 }}
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await Promise.all([cargarLista(), cargarLineas(), cargarSucursales(), enviar()]); setRecargando(false); }} />}>
        {inventario && !otro ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {(inventarios?.length ?? 0) > 1 ? (
              <View style={{ flex: 1 }}><CampoDeEleccion texto={inventario.nombre} onPress={() => setEligiendo(true)} /></View>
            ) : <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 17, fontWeight: '600' }} numberOfLines={1}>{inventario.nombre}</Text>}
            {estado ? <Pildora texto={estado} color={colorEstado()} /> : null}
          </View>
        ) : null}
        {inventario && !otro && seccion !== 'contado' && nombreDeSucursal(inventario.branch_id)
          ? <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{nombreDeSucursal(inventario.branch_id)}</Text> : null}
        {!otro && seccion === 'contar' && escrito.trim().length < 2 ? <EnVivo vivo={vivo} /> : null}
        {cuerpo}
        {inventario && !otro && abierto && seccion === 'contar' && escrito.trim().length < 2 && permisos?.puede_resolver ? <BotonGrande texto="Quiénes cuentan" borde onPress={() => setEquipo(true)} /> : null}
        {inventario && !otro && permisos?.puede_resolver && (seccion === 'contado' || (seccion === 'contar' && escrito.trim().length < 2))
          ? <BotonGrande texto="Abrir otro inventario" borde onPress={() => { setEscrito(''); setOtro(true); }} /> : null}
      </ScrollView>

      <ElegirDeLista visible={eligiendo} titulo="Inventario" valor={id}
        opciones={(inventarios ?? []).map((i) => ({ id: i.id, label: i.nombre, detalle: ESTADO[i.estado]?.[0] }))}
        onElegir={(v) => { setElegidoId(Number(v) || v); setSeccion('contar'); }} onCerrar={() => setEligiendo(false)} />
      <ElegirDeLista visible={eligiendoSucursal} titulo="¿De qué sucursal es?" valor={idDeSucursal ? inventario?.branch_id ?? null : sucursalNueva}
        opciones={(sucursalesDeEste ?? []).map((x) => ({ id: x.id, label: x.nombre, detalle: x.lista ? undefined : 'Todavía no se puede aprobar' }))}
        onElegir={(v) => ponerSucursal(Number(v))} onCerrar={() => setEligiendoSucursal(false)} />
      <Escaner visible={escaneando} titulo="Inventario inicial" ayuda="Apunta al código de barras del producto."
        pie={resumen ? `${formatQty(resumen.lineas + cola.length)} ${resumen.lineas + cola.length === 1 ? 'contado' : 'contados'}` : undefined}
        onCodigo={leido} onCerrar={() => setEscaneando(false)} />
      {hoja ? (
        <HojaDeConteo inventarioId={id} producto={hoja.producto} codigo={hoja.codigo} descripcion={hoja.descripcion} srs={hoja.srs} recontar={hoja.recontar} aMano={!!hoja.aMano}
          puedeVerCostos={!!permisos?.puede_ver_costos} guardaVineta={guardaVineta} guardaSrs={guardaSrs} vivo={vivo} onCerrar={() => setHoja(null)} onGuardado={guardado} onSigue={sigue} onQuitado={() => { setVuelta((v) => v + 1); cargarLineas(); }} onSinPresentacion={sinPresentacion}
          avisoCodigo={hoja.producto && avisoCodigo?.productoId === hoja.producto.id ? avisoCodigo : null} onDeshacerCodigo={deshacerCodigo} />
      ) : null}
      {cerrando && id ? (
        <AntesDeCerrar inventarioId={id} permisos={permisos} repetidos={repetidosPorRevisar(lineas).length} puedeCambiarPrecio={!!permisos?.puede_cambiar_precio} onCerrar={() => setCerrando(false)} onCerrarInventario={cerrar} />
      ) : null}
      {equipo && id ? (
        <EquipoDeConteo inventarioId={id} onCerrar={() => setEquipo(false)}
          onGuardado={(n) => { setEquipo(false); listo('Equipo guardado', `${n} ${n === 1 ? 'persona' : 'personas'}`); cargarLista(); }} />
      ) : null}
      <ElegirDeLista visible={!!varios} titulo={`El código ${varios?.codigo ?? ''} es de varios`}
        opciones={(varios?.productos ?? []).map((p) => ({ id: p.id, label: p.nombre }))} valor={null}
        onElegir={(v) => { const p = varios.productos.find((x) => String(x.id) === String(v)); const c = varios.codigo; setVarios(null); setTimeout(() => setHoja({ producto: p, codigo: c }), RESPIRO); }}
        onCerrar={() => setVarios(null)} />
      {creando ? (
        <ProductoNuevo inicial={creando} inventarioId={id} onCerrar={() => setCreando(null)}
          onCreado={(ficha, x) => {
            setCreando(null); setDesconocido(null);
            marcarProductosCreados(id, ficha.id);
            if (conCodigosYTotales(permisos)) ligarProductoCreado(id, creando.barcode, ficha.id, x?.presentaciones);
            listo('Producto creado', ficha?.nombre ?? '');
            setTimeout(() => setHoja({ producto: { id: ficha.id, nombre: ficha.nombre, regulado: ficha.regulado, perecedero: ficha.perecedero, codigo_barras: ficha.barcode }, codigo: ficha.barcode, srs: x?.srs ?? null }), RESPIRO);
          }} />
      ) : null}
    </>
  );
}
